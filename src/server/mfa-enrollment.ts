import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '@/lib/action-result';
import { checkSession } from './access';
import { transaction } from './storage';

const lifetime = 5 * 60_000;
const expired = () => new AppError('CONFLICT', 'Este cadastro expirou ou foi substituído. Inicie um novo cadastro nesta sessão.');

function nonceHash(id: string) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(id)) throw expired();
  return createHash('sha256').update(id).digest('hex');
}

/** Better Auth 1.7 stores pending and active TOTP credentials in the same table.
 * Never delete a verified factor, a factor of an active account or a newer setup.
 */
function discardUnverified(db: DatabaseSync, userId: string) {
  db.prepare(`DELETE FROM "twoFactor" WHERE userId=? AND verified=0
    AND EXISTS (SELECT 1 FROM "user" u WHERE u.id="twoFactor".userId AND COALESCE(u.twoFactorEnabled,0)=0)
    AND NOT EXISTS (SELECT 1 FROM console_mfa_enrollment e WHERE e.user_id="twoFactor".userId)`).run(userId);
}

/** Clean old, expired and orphaned credentials even after a closed tab or a server restart.
 * A session deletion cascades to console_mfa_enrollment, but not to the provider's credential.
 */
export function startEnrollmentCleanup(db: DatabaseSync, busy: Set<string>) {
  function sweep() {
    const stale = db.prepare(`
      SELECT e.user_id FROM console_mfa_enrollment e
      LEFT JOIN "session" s ON s.id=e.session_id AND s.userId=e.user_id
      WHERE e.nonce_hash IS NULL OR e.expires_at IS NULL OR e.expires_at<=?
        OR s.id IS NULL OR julianday(s.expiresAt)<=julianday('now')
      UNION
      SELECT f.userId FROM "twoFactor" f JOIN "user" u ON u.id=f.userId
      WHERE f.verified=0 AND COALESCE(u.twoFactorEnabled,0)=0
        AND NOT EXISTS (SELECT 1 FROM console_mfa_enrollment e WHERE e.user_id=f.userId)`).all(Date.now());
    if (stale.length) transaction(db, () => {
      for (const row of stale) {
        const id = String(row.user_id);
        if (busy.has(id)) continue;
        db.prepare('DELETE FROM console_mfa_enrollment WHERE user_id=?').run(id);
        discardUnverified(db, id);
      }
    });
  }
  sweep();
  const timer = setInterval(() => {
    if (!db.isOpen) return clearInterval(timer);
    try { sweep(); } catch { console.error('[firebird-console] Falha ao descartar inscrições de MFA expiradas.'); }
  }, 5_000);
  timer.unref();
}

export function saveEnrollment(db: DatabaseSync, userId: string, sessionId: string) {
  const enrollmentId = randomBytes(32).toString('base64url');
  const expiresAt = Date.now() + lifetime;
  transaction(db, () => {
    if (checkSession(db, userId, sessionId, true).enabled) throw expired();
    db.prepare(`INSERT INTO console_mfa_enrollment(user_id,session_id,nonce_hash,expires_at) VALUES (?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET session_id=excluded.session_id,
        nonce_hash=excluded.nonce_hash,expires_at=excluded.expires_at`).run(userId, sessionId, nonceHash(enrollmentId), expiresAt);
  });
  return { enrollmentId, expiresAt };
}

export function discardEnrollment(db: DatabaseSync, userId: string, sessionId: string, enrollmentId: string) {
  transaction(db, () => {
    checkSession(db, userId, sessionId, true);
    const row = db.prepare('DELETE FROM console_mfa_enrollment WHERE user_id=? AND session_id=? AND nonce_hash=?')
      .run(userId, sessionId, nonceHash(enrollmentId));
    if (row.changes) discardUnverified(db, userId);
  });
}

export function requireEnrollment(db: DatabaseSync, userId: string, sessionId: string, enrollmentId: string) {
  const row = db.prepare('SELECT expires_at FROM console_mfa_enrollment WHERE user_id=? AND session_id=? AND nonce_hash=?')
    .get(userId, sessionId, nonceHash(enrollmentId));
  if (!row) throw expired();
  if (Number(row.expires_at) <= Date.now()) {
    discardEnrollment(db, userId, sessionId, enrollmentId);
    throw expired();
  }
}

export function requireDisableAllowed(db: DatabaseSync, userId: string, sessionId: string) {
  const { enabled, required } = checkSession(db, userId, sessionId);
  if (required) throw new AppError('MFA_REQUIRED', 'A política desta instalação exige MFA. Não é possível desativá-lo.');
  if (!enabled) throw new AppError('CONFLICT', 'O autenticador não está ativo nesta conta.');
}

/** Runs after credential verification, immediately before Better Auth changes the user flag. */
export function guardFactorChange(db: DatabaseSync, session: { id: string; userId: string } | undefined, enabled: boolean) {
  if (!session) throw new AppError('UNAUTHENTICATED', 'Entre novamente para continuar.');
  const { id, userId } = session;
  if (!enabled) return requireDisableAllowed(db, userId, id);
  if (checkSession(db, userId, id, true).enabled || !db.prepare(`
    SELECT 1 FROM console_mfa_enrollment WHERE user_id=? AND session_id=? AND expires_at>? AND nonce_hash IS NOT NULL
  `).get(userId, id, Date.now())) throw expired();
}
