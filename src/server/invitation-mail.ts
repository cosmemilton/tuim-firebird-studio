import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AppError, type InvitationDelivery } from '@/lib/action-result';
import { productName } from '@/lib/product';
import { getContext } from './auth';
import { invitationTokenHash, invitationUrl, newInvitationToken, pendingInvitationForToken, registerInvitationAlias } from './invitation-link';
import { authorizeMailHistory, finishMailLog, retryInvitationId, startMailLog, type Outcome } from './mail-history';
import { deliverConsoleMail } from './mail-transport';
import { authorizeInvitations } from './membership';
import { currentSession } from './mfa';
import { transaction } from './storage';

type InvitationMessage = { email: string; url: string; expiresAt: number };
const sendLease = 3 * 60_000;
const resendInterval = 30_000;
const failureCooldown = 60_000;
const maxFailuresInBurst = 12;
const notPending = () => new AppError('CONFLICT', 'O convite já não está pendente.');

async function deliverMail(message: InvitationMessage): Promise<Outcome> {
  const expiry = new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(message.expiresAt);
  return deliverConsoleMail({ email: message.email, subject: `Convite de acesso ao ${productName}`,
    text: `Você recebeu um convite para acessar o ${productName}. Abra o link para criar sua conta de suporte.\n\n${message.url}\n\nO convite é pessoal e pode ser usado uma vez, até ${expiry} (UTC).` });
}

function reserve(db: DatabaseSync, actor: string, sessionId: string, id: string, active: boolean, knownToken?: string, retryOf?: string, privateDelivery = true) {
  return transaction(db, () => {
    authorizeInvitations(db, actor, sessionId);
    if (retryOf && retryInvitationId(db, retryOf) !== id) throw notPending();
    const now = Date.now();
    const invitation = db.prepare(`SELECT i.email,i.expires_at,d.attempts,d.started_at,d.completed_at,d.sent_at
      FROM console_invitation i LEFT JOIN console_invitation_delivery d ON d.invitation_id=i.id
      WHERE i.id=? AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>?`).get(id, now);
    if (!invitation) throw notPending();
    if (active || (invitation.started_at !== null && invitation.completed_at === null && now - Number(invitation.started_at) < sendLease)) {
      throw new AppError('CONFLICT', 'Já existe um envio em andamento para este convite.');
    }
    const failures = now - Number(invitation.completed_at) < failureCooldown ? Number(invitation.attempts) : 0;
    if (failures >= maxFailuresInBurst) throw new AppError('RATE_LIMITED', 'Houve várias tentativas sem confirmação. Aguarde um minuto para reenviar.');
    if (invitation.sent_at !== null && now - Number(invitation.sent_at) < resendInterval) {
      throw new AppError('RATE_LIMITED', 'O servidor de e-mail já aceitou este convite. Aguarde alguns segundos para reenviar.');
    }
    if (knownToken !== undefined && (pendingInvitationForToken(db, knownToken)?.id !== id
      || db.prepare('SELECT 1 FROM console_invitation_email_proof WHERE token_hash=?').get(invitationTokenHash(knownToken)))) {
      throw new AppError('INVALID_INVITE', 'O link informado não pertence a este convite.');
    }
    const token = knownToken ?? newInvitationToken();
    if (knownToken === undefined) registerInvitationAlias(db, id, token);
    const mailingToken = privateDelivery ? newInvitationToken() : token;
    const mailingHash = privateDelivery ? invitationTokenHash(mailingToken) : null;
    if (mailingHash) {
      registerInvitationAlias(db, id, mailingToken);
      db.prepare('INSERT INTO console_invitation_email_proof(token_hash) VALUES (?)').run(mailingHash);
    }
    const attempt = randomUUID();
    db.prepare(`INSERT INTO console_invitation_delivery(invitation_id,attempt_id,attempts,started_at)
      VALUES (?,?,?,?) ON CONFLICT(invitation_id) DO UPDATE SET attempt_id=excluded.attempt_id,
      attempts=excluded.attempts,started_at=excluded.started_at,completed_at=NULL`).run(id, attempt, failures + 1, now);
    const log = startMailLog(db, 'invite', String(invitation.email), id, retryOf);
    return { attempt, log, mailingHash, link: { id, token, url: invitationUrl(token) },
      message: { email: String(invitation.email), expiresAt: Number(invitation.expires_at), url: invitationUrl(mailingToken) } };
  });
}

/** The private alias proves mailbox possession; the separately returned manual link does not. */
export async function sendPendingInvitation(
  actor: string, sessionId: string, id: string, knownToken?: string,
  deliver?: (message: InvitationMessage) => Promise<boolean>, retryOf?: string,
): Promise<InvitationDelivery> {
  const { db, sendingInvitations } = await getContext();
  const { attempt, link, message, mailingHash, log } = reserve(db, actor, sessionId, id, sendingInvitations.has(id), knownToken, retryOf, !deliver);
  sendingInvitations.add(id);
  try {
    const outcome: Outcome = await (deliver
      ? deliver(message).then(ok => ok ? { status: 'accepted' } as const : { status: 'failed', reason: 'rejected' } as const)
      : deliverMail(message)).catch(() => ({ status: 'uncertain', reason: 'unconfirmed' }) as const);
    const accepted = outcome.status === 'accepted';
    const now = Date.now();
    const recorded = transaction(db, () => {
      finishMailLog(db, log, outcome);
      // A relay can accept DATA and disconnect before acknowledging it; only definitive failure invalidates this alias.
      if (mailingHash && outcome.status === 'failed') db.prepare('DELETE FROM console_invitation_alias WHERE token_hash=?').run(mailingHash);
      return db.prepare(`UPDATE console_invitation_delivery SET completed_at=?,
      sent_at=CASE WHEN ? THEN ? ELSE sent_at END,attempts=CASE WHEN ? THEN 0 ELSE attempts END
      WHERE invitation_id=? AND attempt_id=?`).run(now, accepted ? 1 : 0, now, accepted ? 1 : 0, id, attempt);
    });
    authorizeInvitations(db, actor, sessionId);
    if (!recorded.changes || !pendingInvitationForToken(db, link.token)) throw notPending();
    return { ...link, delivery: accepted ? 'sent' : 'failed' };
  } finally {
    sendingInvitations.delete(id);
  }
}

export async function retryFailedMail(headers: Headers, logId: string) {
  const { userId, sessionId } = await currentSession(headers);
  const { db } = await getContext();
  authorizeMailHistory(db, userId, sessionId);
  if (!/^[a-f0-9-]{36}$/.test(logId)) throw notPending();
  const invitationId = retryInvitationId(db, logId);
  const result = await sendPendingInvitation(userId, sessionId, invitationId, undefined, undefined, logId);
  return result.delivery;
}
