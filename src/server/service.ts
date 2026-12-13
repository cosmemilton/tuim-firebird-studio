import 'server-only';
import { cookies, headers } from 'next/headers';
import { AppError } from '@/lib/action-result';
import { checkSession, sessionAccess } from './access';
import { isElectronDesktop } from './electron-mode';
import { getContext, translateSignInError } from './auth';
import { clearLoginFailures, reserveLogin } from './login-limit';
import { ADMIN_EMAIL, isInstalled, issueInvitation, linkForInvitation, listFor, revokeFor } from './membership';
import { sendPendingInvitation } from './invitation-mail';
import {
  acknowledgeReceipt, beginSetup, cancelSetup, changePolicy, confirmSetup, currentSession, disableFactor,
  readRecoveryReceipt, verifyChallenge,
} from './mfa';

export { acceptInvitation, bootstrapAdministrator, isInstalled } from './membership';
export type { Invitation, Viewer } from './membership';

/** Next synchronizes cookies() after a Server Action rotates a session. headers() still holds the incoming Cookie. */
export async function sessionHeaders() {
  const [incoming, cookieStore] = await Promise.all([headers(), cookies()]);
  const result = new Headers(incoming);
  const cookieHeader = cookieStore.getAll().map(({ name, value }) => name + '=' + encodeURIComponent(value)).join('; ');
  result.set('cookie', cookieHeader);
  return result;
}

export async function signIn(identifier: string, password: string): Promise<{ challengeRequired: boolean }> {
  if (!(await isInstalled())) throw new AppError('NOT_INSTALLED', 'O administrador precisa concluir a instalação no servidor.');
  if (typeof identifier !== 'string' || typeof password !== 'string' || identifier.length > 254 || password.length > 128 || !password || !identifier.trim()) {
    throw new AppError('INVALID_CREDENTIALS', 'Usuário ou senha inválidos.');
  }
  const value = identifier.toLowerCase().trim();
  const email = value === 'administrator' ? ADMIN_EMAIL : value;
  const { db, auth } = await getContext();
  reserveLogin(db, email);
  if (isElectronDesktop() && value !== 'administrator') {
    throw new AppError('INVALID_CREDENTIALS', 'Usuário ou senha inválidos.');
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError('INVALID_CREDENTIALS', 'Usuário ou senha inválidos.');
  try {
    const result = await auth.api.signInEmail({ body: { email, password, rememberMe: false }, headers: await sessionHeaders() });
    clearLoginFailures(db, email);
    return { challengeRequired: 'twoFactorRedirect' in result && result.twoFactorRedirect === true };
  } catch (error) {
    translateSignInError(error);
  }
}

export async function signOut(): Promise<void> {
  const { auth } = await getContext();
  await auth.api.signOut({ headers: await sessionHeaders() });
}

export async function getViewer() {
  const { auth, db } = await getContext();
  const session = await auth.api.getSession({ headers: await sessionHeaders() });
  const access = session && sessionAccess(db, session.user.id, session.session.id);
  return access ? { ...access.viewer, mfaEnabled: access.enabled } : null;
}

export async function getMfaState() {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  const { db } = await getContext();
  const { required, enabled } = checkSession(db, userId, sessionId, true);
  return { required, enabled };
}

export async function beginMfaSetup(password: string) { return beginSetup(await sessionHeaders(), password); }
export async function confirmMfaSetup(code: string, enrollmentId: string) { return confirmSetup(await sessionHeaders(), code, enrollmentId); }
export async function cancelMfaSetup(enrollmentId: string) { return cancelSetup(await sessionHeaders(), enrollmentId); }
export async function disableMfa(password: string) { return disableFactor(await sessionHeaders(), password); }
export async function verifyMfa(code: string, method: 'totp' | 'recovery') { return verifyChallenge(await sessionHeaders(), code, method); }
export async function setMfaPolicy(required: boolean, password: string) { return changePolicy(await sessionHeaders(), required, password); }

export async function getPendingRecoveryCodes() {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return readRecoveryReceipt(userId, sessionId);
}
export async function acknowledgeRecoveryCodes() {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return acknowledgeReceipt(userId, sessionId);
}

export async function listInvitations() {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return listFor(userId, sessionId);
}
export async function createInvitation(email: string) {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return issueInvitation(userId, email, sessionId);
}
export async function getInvitationLink(id: string) {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return linkForInvitation(userId, id, sessionId);
}
export async function createAndSendInvitation(email: string) {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  const { id, token } = await issueInvitation(userId, email, sessionId);
  return sendPendingInvitation(userId, sessionId, id, token);
}
export async function sendInvitation(id: string, token?: string) {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return sendPendingInvitation(userId, sessionId, id, token);
}
export async function revokeInvitation(id: string) {
  const { userId, sessionId } = await currentSession(await sessionHeaders());
  return revokeFor(userId, id, sessionId);
}
