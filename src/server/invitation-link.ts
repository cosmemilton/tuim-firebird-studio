import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const newInvitationToken = () => randomBytes(32).toString('base64url');
export const invitationTokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Repeated history reads return the same secret link without storing its plaintext. */
export function historyToken(id: string, installationSecret: string) {
  return createHmac('sha256', installationSecret).update('firebird-console/invitation-history/v1\0').update(id).digest('base64url');
}

export function registerInvitationAlias(db: DatabaseSync, id: string, token: string) {
  const hash = invitationTokenHash(token);
  const existing = db.prepare('SELECT invitation_id FROM console_invitation_alias WHERE token_hash=?').get(hash);
  if (existing) {
    if (existing.invitation_id !== id) throw new Error('Alias de convite inconsistente');
    return;
  }
  db.prepare('INSERT INTO console_invitation_alias(token_hash,invitation_id) VALUES (?,?)').run(hash, id);
}

export function invitationUrl(token: string) {
  const url = new URL('/convite', process.env.FIREBIRD_CONSOLE_URL || 'http://localhost:3000');
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('URL pública do console inválida');
  }
  url.hash = token;
  return url.href;
}

export function pendingInvitationForToken(db: DatabaseSync, token: string) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  const key = invitationTokenHash(token);
  return db.prepare(`SELECT id,email FROM console_invitation WHERE id IN (
    SELECT id FROM console_invitation WHERE token_hash=?
    UNION ALL SELECT invitation_id FROM console_invitation_alias WHERE token_hash=?
  ) AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?`).get(key, key, Date.now());
}
