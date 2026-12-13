import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { MailEntry, MailKind, MailReason } from '@/lib/mail-history';
import { getContext } from './auth';
import { ensureMailTables } from './mail-schema';
import { authorizeInvitations } from './membership';
import { currentSession } from './mfa';

const retention = 90 * 24 * 60 * 60_000;
const uncertainAfter = 3 * 60_000;
const pageSize = 25;
const pageNumber = z.number().int().min(0).max(1000);
type Outcome = { status: 'accepted' | 'failed' | 'uncertain'; reason?: MailReason };
export type { Outcome };
export const mailRetryDelay = 30_000;

const historyAvailabilitySql = `SELECT 1 FROM console_smtp_settings s
  JOIN console_mail_accepted a ON a.id=s.id WHERE s.id=1 AND s.enabled=1`;

function historyAvailable(db: DatabaseSync) {
  ensureMailTables(db);
  return Boolean(db.prepare(historyAvailabilitySql).get());
}

export async function isMailHistoryAvailable() {
  const { db } = await getContext();
  return historyAvailable(db);
}

export function authorizeMailHistory(db: DatabaseSync, userId: string, sessionId: string) {
  authorizeInvitations(db, userId, sessionId);
  if (!historyAvailable(db)) {
    throw new AppError('FORBIDDEN', 'O histórico de e-mail não está disponível.');
  }
}

export function maskRecipient(email: string) {
  const parts = email.split('@');
  const domain = parts[1]?.split('.');
  return parts[0]?.slice(0, 1) + '•••@' + (domain?.[0]?.slice(0, 1) || '•') + '•••.' + (domain?.at(-1) || '•••');
}

export function startMailLog(db: DatabaseSync, kind: MailKind, recipient: string, invitationId?: string, retryOf?: string) {
  ensureMailTables(db);
  const now = Date.now();
  db.prepare('DELETE FROM console_mail_log WHERE at<?').run(now - retention);
  const id = randomUUID();
  db.prepare(`INSERT INTO console_mail_log(id,kind,recipient,status,at,invitation_id,retry_of)
    VALUES (?,?,?,'pending',?,?,?)`).run(id, kind, maskRecipient(recipient), now, invitationId ?? null, retryOf ?? null);
  return id;
}

export function finishMailLog(db: DatabaseSync, id: string, outcome: Outcome) {
  db.prepare('UPDATE console_mail_log SET status=?,reason=? WHERE id=? AND status=\'pending\'')
    .run(outcome.status, outcome.reason ?? null, id);
}

const canRetry = `l.kind='invite' AND l.status='failed' AND l.retry_of IS NULL AND l.at<=?
  AND EXISTS (${historyAvailabilitySql})
  AND i.id IS NOT NULL AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at>?
  AND NOT EXISTS (SELECT 1 FROM console_mail_log next WHERE next.invitation_id=l.invitation_id
    AND (next.at>l.at OR (next.at=l.at AND next.id<>l.id)))`;

export function retryInvitationId(db: DatabaseSync, id: string) {
  const now = Date.now();
  const found = db.prepare(`SELECT i.id FROM console_mail_log l JOIN console_invitation i ON i.id=l.invitation_id
    WHERE ${canRetry} AND l.id=?`).get(now - mailRetryDelay, now, id);
  if (!found) throw new AppError('CONFLICT', 'Esta tentativa não pode mais ser reenviada pelo histórico.');
  return String(found.id);
}

function mailEntry(record: Record<string, SQLOutputValue>, now: number): MailEntry {
  const timestamp = Number(record.at);
  const stale = record.status === 'pending' && timestamp < now - uncertainAfter;
  return {
    id: String(record.id),
    kind: record.kind as MailKind,
    recipient: maskRecipient(String(record.recipient)),
    status: stale ? 'uncertain' : record.status as MailEntry['status'],
    reason: stale ? 'unconfirmed' : record.reason as MailEntry['reason'],
    at: new Date(timestamp).toISOString(),
    retryable: record.can_retry === 1,
  };
}

export async function readMailHistory(headers: Headers, page: unknown) {
  const { userId, sessionId } = await currentSession(headers);
  const { db } = await getContext();
  authorizeMailHistory(db, userId, sessionId);
  const parsed = pageNumber.safeParse(page);
  if (!parsed.success) throw new AppError('VALIDATION', 'Escolha uma página válida do histórico de e-mail.');
  const offset = parsed.data * pageSize;
  const now = Date.now();
  const records = db.prepare(`SELECT l.*,CASE WHEN ${canRetry} THEN 1 ELSE 0 END AS can_retry
    FROM console_mail_log l LEFT JOIN console_invitation i ON i.id=l.invitation_id
    WHERE l.at>=? ORDER BY l.at DESC,l.id DESC LIMIT ? OFFSET ?`)
    .all(now - mailRetryDelay, now, now - retention, pageSize + 1, offset);
  return {
    hasNext: records.length > pageSize,
    entries: records.slice(0, pageSize).map(record => mailEntry(record, now)),
  };
}
