import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '@/lib/action-result';
import { isElectronDesktop } from './electron-mode';

export const ADMIN_EMAIL = 'administrator@console.invalid';

export function canStartSession(db: DatabaseSync, userId: string) {
  if (!isElectronDesktop()) return true;
  // A profile already protected by MFA cannot be unlocked through a password-only desktop login.
  return !!db.prepare(`
    SELECT 1 FROM "user" u JOIN console_member m ON m.user_id=u.id
    WHERE u.id=? AND u.email=? AND m.role='admin' AND COALESCE(u.twoFactorEnabled, 0)=0
  `).get(userId, ADMIN_EMAIL);
}

/** Password-only sessions of an enrolled user never inherit another session's MFA. */
export function sessionAccess(db: DatabaseSync, userId: string, sessionId: string) {
  const row = db.prepare(`
    SELECT u.id, u.name, u.email, m.role, u.twoFactorEnabled AS enabled, p.required, proof.session_id AS proof,
           receipt.session_id AS pending_receipt
    FROM "session" s JOIN "user" u ON u.id=s.userId JOIN console_member m ON m.user_id=u.id
    JOIN console_mfa_policy p ON p.id=1 LEFT JOIN console_mfa_session proof ON proof.session_id=s.id
    LEFT JOIN console_mfa_recovery_receipt receipt ON receipt.session_id=proof.session_id
    WHERE s.id=? AND s.userId=? AND julianday(s.expiresAt)>julianday('now')
  `).get(sessionId, userId);
  if (!row || (row.role !== 'admin' && row.role !== 'support') || (row.enabled && !row.proof)) return null;
  if (isElectronDesktop() && (row.role !== 'admin' || row.email !== ADMIN_EMAIL)) return null;
  const enabled = Boolean(row.enabled);
  const required = Boolean(row.required);
  return {
    viewer: { id: String(row.id), name: String(row.name), role: row.role as 'admin' | 'support',
      requiresMfaSetup: required && !enabled, hasPendingRecoveryCodes: Boolean(row.pending_receipt) },
    enabled, required,
  };
}

export function checkSession(db: DatabaseSync, userId: string, sessionId: string, allowEnrollment = false) {
  const access = sessionAccess(db, userId, sessionId);
  if (!access) throw new AppError('UNAUTHENTICATED', 'Entre novamente para continuar.');
  if (!allowEnrollment && access.viewer.requiresMfaSetup) {
    throw new AppError('MFA_REQUIRED', 'Ative a autenticação em duas etapas para continuar.');
  }
  if (!allowEnrollment && access.viewer.hasPendingRecoveryCodes) {
    throw new AppError('MFA_REQUIRED', 'Confirme que guardou os códigos de recuperação para continuar.');
  }
  return access;
}
