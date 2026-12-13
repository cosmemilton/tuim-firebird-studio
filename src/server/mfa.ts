import { isAPIError } from 'better-auth/api';
import { parseCookies, serializeSignedCookie } from 'better-call';
import { randomBytes } from 'node:crypto';
import { AppError } from '@/lib/action-result';
import { checkSession } from './access';
import { getContext } from './auth';
import { assertGoogleRevision } from './google-settings';
import { clearLoginFailures, reserveLogin } from './login-limit';
import { discardEnrollment, requireDisableAllowed, requireEnrollment, saveEnrollment } from './mfa-enrollment';
import { transaction } from './storage';

export async function currentSession(headers: Headers) {
  const { auth } = await getContext();
  const session = await auth.api.getSession({ headers });
  if (!session) throw new AppError('UNAUTHENTICATED', 'Entre novamente para continuar.');
  return { userId: session.user.id, sessionId: session.session.id };
}

function passwordInput(password: string) {
  if (typeof password !== 'string' || !password || password.length > 128) throw new AppError('VALIDATION', 'Informe sua senha atual.');
}

function codeInput(raw: string, method: 'totp' | 'recovery') {
  const code = typeof raw === 'string' ? raw.trim() : '';
  const format = method === 'recovery' ? /^[a-zA-Z0-9]{5}-[a-zA-Z0-9]{5}$/ : /^\d{6}$/;
  if (!format.test(code)) throw new AppError('INVALID_MFA_CODE', 'Confira o código informado e tente novamente.');
  return code;
}

function translateMfaError(error: unknown): never {
  if (isAPIError(error)) {
    switch (error.body?.code) {
      case 'INVALID_PASSWORD': throw new AppError('INVALID_CREDENTIALS', 'A senha atual está incorreta.');
      case 'INVALID_CODE':
      case 'INVALID_BACKUP_CODE': throw new AppError('INVALID_MFA_CODE', 'Confira o código informado e tente novamente.');
      case 'INVALID_TWO_FACTOR_COOKIE':
      case 'UNAUTHORIZED': throw new AppError('UNAUTHENTICATED', 'O acesso expirou. Entre novamente para continuar.');
      case 'TOTP_ALREADY_ENABLED': throw new AppError('CONFLICT', 'O autenticador já está ativo nesta conta.');
      case 'TOTP_NOT_ENABLED': throw new AppError('CONFLICT', 'Inicie o cadastro do autenticador novamente.');
      case 'TOO_MANY_ATTEMPTS_REQUEST_NEW_CODE':
      case 'ACCOUNT_TEMPORARILY_LOCKED': throw new AppError('RATE_LIMITED', 'Muitas tentativas. Aguarde e inicie um novo acesso.');
    }
    if (error.statusCode === 429) throw new AppError('RATE_LIMITED', 'Muitas tentativas. Aguarde antes de tentar novamente.');
  }
  throw error;
}

/** Setup mutates a single provider record per user. Serialize those writes in the single-replica console. */
async function withFactorChange<T>(headers: Headers, kind: 'setup' | 'cancel' | 'disable',
  action: (ids: {userId: string; sessionId: string}) => Promise<T>) {
  const ids = await currentSession(headers);
  const { db, enrollingUsers } = await getContext();
  const access = checkSession(db, ids.userId, ids.sessionId, true);
  if (kind === 'setup' && access.enabled) throw new AppError('CONFLICT', 'O autenticador já está ativo nesta conta.');
  if (kind === 'disable') requireDisableAllowed(db, ids.userId, ids.sessionId);
  if (enrollingUsers.has(ids.userId)) throw new AppError('CONFLICT', 'Uma alteração de MFA já está em andamento. Tente novamente.');
  enrollingUsers.add(ids.userId);
  try { return await action(ids); }
  catch (error) { translateMfaError(error); }
  finally { enrollingUsers.delete(ids.userId); }
}

export async function beginSetup(headers: Headers, password: string) {
  passwordInput(password);
  return withFactorChange(headers, 'setup', async ({userId, sessionId}) => {
    const { db, auth } = await getContext();
    reserveLogin(db, 'mfa-password:' + userId);
    const setup = await auth.api.enableTwoFactor({ headers, body: { password, method: 'totp' } });
    if (!('totpURI' in setup) || !setup.totpURI) throw new Error('MFA enrollment response incomplete');
    const enrollment = saveEnrollment(db, userId, sessionId);
    clearLoginFailures(db, 'mfa-password:' + userId);
    return { totpURI: setup.totpURI, ...enrollment };
  });
}

export async function cancelSetup(headers: Headers, enrollmentId: string) {
  return withFactorChange(headers, 'cancel', async ({userId, sessionId}) => {
    const { db } = await getContext();
    discardEnrollment(db, userId, sessionId, enrollmentId);
  });
}

async function sessionFromResponse(responseHeaders: Headers) {
  const { auth } = await getContext();
  const cookie = responseHeaders.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
  return auth.api.getSession({ headers: new Headers({ cookie }) });
}

export async function disableFactor(headers: Headers, password: string) {
  passwordInput(password);
  return withFactorChange(headers, 'disable', async ({userId, sessionId}) => {
    const { db, auth } = await getContext();
    reserveLogin(db, 'mfa-password:' + userId);
    const result = await auth.api.disableTwoFactor({ headers, body: { password }, returnHeaders: true });
    const session = await sessionFromResponse(result.headers);
    if (!session || session.user.id !== userId || session.session.id === sessionId || session.user.twoFactorEnabled) {
      throw new Error('MFA session rotation incomplete');
    }
    try {
      transaction(db, () => {
        const access = checkSession(db, userId, session.session.id);
        if (access.enabled || db.prepare('SELECT 1 FROM "twoFactor" WHERE userId=?').get(userId)) {
          throw new Error('MFA deactivation incomplete');
        }
        db.prepare('DELETE FROM "session" WHERE userId=? AND id<>?').run(userId, session.session.id);
        clearLoginFailures(db, 'mfa-password:' + userId);
      });
    } catch (error) {
      db.prepare('DELETE FROM "session" WHERE id=?').run(session.session.id);
      throw error;
    }
  });
}

/** Verification rotates/creates the session. Only record proof for the exact signed cookie issued by the provider. */
async function recordVerifiedSession(responseHeaders: Headers, expectedUserId?: string, googleRevision?: number) {
  const { db } = await getContext();
  const session = await sessionFromResponse(responseHeaders);
  if (!session || !session.user.twoFactorEnabled || (expectedUserId && session.user.id !== expectedUserId)) {
    throw new Error('MFA session rotation incomplete');
  }
  try {
    transaction(db, () => {
      if (googleRevision !== undefined) assertGoogleRevision(db, googleRevision);
      db.prepare('INSERT OR IGNORE INTO console_mfa_session(session_id) VALUES (?)').run(session.session.id);
      if (!checkSession(db, session.user.id, session.session.id, true).enabled) throw new Error('MFA session not active');
      if (expectedUserId) {
        db.prepare('INSERT INTO console_mfa_recovery_receipt(session_id) VALUES (?)').run(session.session.id);
        db.prepare('DELETE FROM "session" WHERE userId=? AND id<>?').run(expectedUserId, session.session.id);
        db.prepare('DELETE FROM console_mfa_enrollment WHERE user_id=?').run(expectedUserId);
      }
    });
  } catch (error) {
    db.prepare('DELETE FROM "session" WHERE id=?').run(session.session.id);
    throw error;
  }
  return { userId: session.user.id, sessionId: session.session.id };
}

/** Better Auth 1.7's TOTP and backup-code endpoints consume these two one-use verification records.
 * Federated sign-in issues the native challenge directly, without first creating a password-only session.
 */
export async function prepareGoogleChallenge(userId: string, revision: number) {
  const { auth } = await getContext();
  const ctx = await auth.$context;
  const id = '2fa-google-' + revision + '-' + randomBytes(32).toString('base64url');
  const attempts = '2fa-attempts-' + id;
  const maxAge = 600;
  const expiresAt = new Date(Date.now() + maxAge * 1000);
  async function discard() {
    await ctx.internalAdapter.deleteVerificationByIdentifier(id);
    await ctx.internalAdapter.deleteVerificationByIdentifier(attempts);
  }
  try {
    const challenge = await ctx.internalAdapter.createVerificationValue({ identifier: id, value: userId, expiresAt });
    const budget = await ctx.internalAdapter.createVerificationValue({ identifier: attempts, value: '0', expiresAt });
    if (!challenge || !budget) throw new Error('MFA challenge creation failed');
    const cookie = ctx.createAuthCookie('two_factor', { maxAge });
    const remember = ctx.authCookies.dontRememberToken;
    const headers = new Headers();
    headers.append('set-cookie', await serializeSignedCookie(cookie.name, id, ctx.secret, cookie.attributes));
    headers.append('set-cookie', await serializeSignedCookie(remember.name, 'true', ctx.secret, remember.attributes));
    return { headers, discard };
  } catch (error) { await discard(); throw error; }
}

export async function readRecoveryReceipt(userId: string, sessionId: string): Promise<string[] | null> {
  const { db, auth } = await getContext();
  const pending = () => checkSession(db, userId, sessionId, true).viewer.hasPendingRecoveryCodes;
  if (!pending()) return null;
  const { backupCodes } = await auth.api.viewBackupCodes({ body: { userId } });
  // Another tab may acknowledge the receipt or revoke the session during decryption.
  return pending() ? backupCodes : null;
}

export async function acknowledgeReceipt(userId: string, sessionId: string) {
  const { db } = await getContext();
  transaction(db, () => {
    checkSession(db, userId, sessionId, true);
    db.prepare('DELETE FROM console_mfa_recovery_receipt WHERE session_id=?').run(sessionId);
  });
}

export async function confirmSetup(headers: Headers, rawCode: string, enrollmentId: string) {
  const code = codeInput(rawCode, 'totp');
  return withFactorChange(headers, 'setup', async ({userId, sessionId}) => {
    const { db, auth } = await getContext();
    requireEnrollment(db, userId, sessionId, enrollmentId);
    reserveLogin(db, 'mfa-enroll:' + userId);
    const verified = await auth.api.verifyTOTP({ headers, body: { code, trustDevice: false }, returnHeaders: true });
    const receipt = await recordVerifiedSession(verified.headers, userId);
    clearLoginFailures(db, 'mfa-enroll:' + userId);
    const recoveryCodes = await readRecoveryReceipt(receipt.userId, receipt.sessionId);
    if (!recoveryCodes) throw new AppError('CONFLICT', 'Os códigos já foram confirmados.');
    return { recoveryCodes };
  });
}

export async function verifyChallenge(headers: Headers, rawCode: string, method: 'totp' | 'recovery') {
  if (method !== 'totp' && method !== 'recovery') throw new AppError('VALIDATION', 'Escolha um método de verificação válido.');
  const code = codeInput(rawCode, method);
  const { auth, db } = await getContext();
  if (await auth.api.getSession({ headers })) throw new AppError('CONFLICT', 'Já existe uma sessão neste navegador.');
  const cookie = (await auth.$context).createAuthCookie('two_factor');
  const signed = parseCookies(headers.get('cookie') ?? '').get(cookie.name) ?? '';
  // Both the identifier and revision belong to the cookie validated by the provider.
  const google = /^2fa-google-(\d+)-/.exec(signed);
  const revision = google ? Number(google[1]) : undefined;
  if (revision !== undefined) assertGoogleRevision(db, revision);
  try {
    const body = { code, trustDevice: false };
    const result = method === 'totp'
      ? await auth.api.verifyTOTP({ headers, body, returnHeaders: true })
      : await auth.api.verifyBackupCode({ headers, body, returnHeaders: true });
    await recordVerifiedSession(result.headers, undefined, revision);
  } catch (error) { translateMfaError(error); }
}

export async function changePolicy(headers: Headers, required: boolean, password: string) {
  if (typeof required !== 'boolean') throw new AppError('VALIDATION', 'Selecione uma política de autenticação válida.');
  passwordInput(password);
  const { userId, sessionId } = await currentSession(headers);
  const { auth, db } = await getContext();
  const authorize = () => {
    const { enabled, viewer } = checkSession(db, userId, sessionId);
    if (viewer.role !== 'admin') {
      throw new AppError('FORBIDDEN', 'Apenas o administrador pode alterar a política de MFA.');
    }
    if (!enabled || !db.prepare('SELECT 1 FROM "twoFactor" WHERE userId=? AND verified=1').get(userId)) {
      throw new AppError('MFA_REQUIRED', 'Ative seu autenticador e confirme os códigos de recuperação antes de alterar a política de MFA.');
    }
  };
  authorize();
  reserveLogin(db, 'mfa-password:' + userId);
  try { await auth.api.verifyPassword({ headers, body: { password } }); }
  catch (error) { translateMfaError(error); }
  transaction(db, () => {
    authorize();
    db.prepare('UPDATE console_mfa_policy SET required=? WHERE id=1').run(required ? 1 : 0);
    clearLoginFailures(db, 'mfa-password:' + userId);
  });
}
