import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { APIError } from 'better-auth';
import { ADMIN_EMAIL, acceptInvitation, bootstrapAdministrator, isInstalled, issueInvitation, listFor, memberFor, revokeFor } from '../src/server/membership';
import { getContext, translateSignInError } from '../src/server/auth';
import { clearLoginFailures, reserveLogin } from '../src/server/login-limit';
import { checkSession } from '../src/server/access';
import { acknowledgeReceipt, beginSetup, changePolicy, confirmSetup, readRecoveryReceipt, verifyChallenge } from '../src/server/mfa';

test('instalação, credenciais e convites mantêm as garantias no SQLite', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'firebird-console-test-'));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_DATA_DIR = dir;
  const { db, auth } = await getContext();
  t.after(() => {
    db.close();
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  });
  assert.equal(await isInstalled(), false);
  await assert.rejects(bootstrapAdministrator('short'), { code: 'VALIDATION' });
  await bootstrapAdministrator('um administrador de testes');
  await assert.rejects(bootstrapAdministrator('outra tentativa de senha'), { code: 'CONFLICT' });
  assert.equal(await isInstalled(), true);
  const admin = String(db.prepare("SELECT user_id FROM console_member WHERE role='admin'").get()!.user_id);
  assert.equal(memberFor(db, admin)?.role, 'admin');
  async function sessionFor(email: string, password: string) {
    const signedIn = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const cookie = signedIn.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    assert.ok(session);
    return { ...session, headers: new Headers({ cookie }) };
  }
  const adminSession = (await sessionFor(ADMIN_EMAIL, 'um administrador de testes')).session.id;

  await t.test('Better Auth autentica a conta, emite cookie e revoga a sessão', async () => {
    await assert.rejects(auth.api.signUpEmail({ body: { email: 'intruso@example.test', name: 'Sem convite', password: 'uma senha comprida' } }));
    await assert.rejects(auth.api.signInEmail({ body: { email: ADMIN_EMAIL, password: 'uma tentativa incorreta' } }));
    const result = await auth.api.signInEmail({ body: { email: ADMIN_EMAIL, password: 'um administrador de testes', rememberMe: false }, asResponse: true });
    assert.equal(result.status, 200);
    const records = result.headers.getSetCookie();
    assert.ok(records.some(value => /httponly/i.test(value)));
    const headers = new Headers({ cookie: records.map(value => value.split(';')[0]).join('; ') });
    assert.equal((await auth.api.getSession({ headers }))?.user.id, admin);
    await auth.api.signOut({ headers });
    assert.equal(await auth.api.getSession({ headers }), null);
  });

  await t.test('distingue origem recusada, credencial inválida e falhas de sessão sem revelar a requisição', async () => {
    const invalid = APIError.from('FORBIDDEN', {code:'INVALID_ORIGIN', message:'marcador-privado'});
    assert.throws(() => translateSignInError(invalid), { code:'FORBIDDEN', message:'Use o endereço configurado para este console e tente novamente.' });
    const sessionError = APIError.from('UNAUTHORIZED', {code:'FAILED_TO_CREATE_SESSION', message:'erro interno'});
    assert.throws(() => translateSignInError(sessionError), cause => cause === sessionError);
    const foreignApiError = Object.assign(new Error('marcador-privado'), {
      name: 'APIError', statusCode: 401, body: { code: 'INVALID_EMAIL_OR_PASSWORD' },
    });
    assert.throws(() => translateSignInError(foreignApiError), { code: 'INVALID_CREDENTIALS', message: 'Usuário ou senha inválidos.' });
    await assert.rejects(async () => {
      try { await auth.api.signInEmail({body:{email:ADMIN_EMAIL, password:'outra senha de testes'}}); }
      catch (cause) { translateSignInError(cause); }
    }, {code:'INVALID_CREDENTIALS'});
    const authContext = await auth.$context;
    const log = t.mock.method(console, 'error', () => {});
    try {
      authContext.logger.error('Invalid origin: marcador-privado', {password:'marcador-privado'});
      assert.equal(log.mock.callCount(), 1);
      assert.doesNotMatch(JSON.stringify(log.mock.calls[0].arguments), /marcador-privado/);
    } finally { log.mock.restore(); }
  });

  await t.test('convite é vinculado ao e-mail e aceito uma única vez, mesmo em paralelo', async () => {
    const { token } = await issueInvitation(admin, '  Ana@Example.Test   ', adminSession);
    assert.match(token, /^[\w-]{43}$/);
    const row = db.prepare('SELECT token_hash, email FROM console_invitation WHERE email=?').get('ana@example.test')!;
    assert.equal(row.token_hash, createHash('sha256').update(token).digest('hex'));
    const results = await Promise.allSettled([acceptInvitation(token, 'Ana Teste', 'senha longa para suporte'), acceptInvitation(token, 'Ana Teste', 'senha longa para suporte')]);
    assert.equal(results.filter(v => v.status === 'fulfilled').length, 1);
    const denied = results.find(v => v.status === 'rejected');
    assert.equal(denied?.reason.code, 'INVALID_INVITE');
    const account = await sessionFor('ana@example.test', 'senha longa para suporte');
    assert.equal(memberFor(db, account.user.id)?.role, 'support');
    assert.equal((await listFor(admin, adminSession)).find(i => i.email === row.email)?.status, 'used');
    await assert.rejects(listFor(account.user.id, account.session.id), { code: 'FORBIDDEN' });
    await assert.rejects(issueInvitation(account.user.id, 'eva@example.test', account.session.id), { code: 'FORBIDDEN' });
    await assert.rejects(revokeFor(account.user.id, 'any', account.session.id), { code: 'FORBIDDEN' });
    await assert.rejects(listFor(admin, account.session.id), { code: 'UNAUTHENTICATED' });
    await assert.rejects(issueInvitation(admin, 'ana@example.test', adminSession), { code: 'CONFLICT' });
  });

  await t.test('convites revogados e expirados não ativam contas', async () => {
    await assert.rejects(issueInvitation(admin, 'bia..teste@example.test', adminSession), { code:'VALIDATION' });
    const old = await issueInvitation(admin, 'bia@example.test', adminSession);
    await assert.rejects(issueInvitation(admin, 'Bia@example.test', adminSession), { code: 'CONFLICT' });
    const first = (await listFor(admin, adminSession)).find(i => i.email === 'bia@example.test')!;
    await revokeFor(admin, first.id, adminSession);
    await assert.rejects(acceptInvitation(old.token, 'Bia', 'senha de teste revogado'), { code: 'INVALID_INVITE' });
    const second = await issueInvitation(admin, 'bia@example.test', adminSession);
    db.prepare('UPDATE console_invitation SET expires_at=0 WHERE email=? AND revoked_at IS NULL').run('bia@example.test');
    await assert.rejects(acceptInvitation(second.token, 'Bia', 'senha de teste expirado'), { code: 'INVALID_INVITE' });
    assert.ok((await listFor(admin, adminSession)).some(i => i.status === 'expired'));
    assert.equal(db.prepare('SELECT id FROM "user" WHERE email=?').get('bia@example.test'), undefined);
  });

  await t.test('expira o limite de tentativas por identificador', () => {
    for (let i=0; i<10; i++) reserveLogin(db, 'teste', 1000);
    assert.throws(() => reserveLogin(db, 'teste', 1000), { code: 'RATE_LIMITED' });
    reserveLogin(db, 'teste', 1000 + 16*60_000);
    clearLoginFailures(db, 'teste');
  });

  await t.test('só a sessão que confirma a inscrição ou o desafio recebe prova de MFA', async () => {
    const password = 'um administrador de testes';
    const enrolling = await sessionFor(ADMIN_EMAIL, password);
    await assert.rejects(changePolicy(enrolling.headers, true, password), { code: 'MFA_REQUIRED' });
    // Legado com política já ativa e Administrator sem fator.
    db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
    await assert.rejects(listFor(admin, adminSession), { code: 'MFA_REQUIRED' });
    await assert.rejects(changePolicy(enrolling.headers, false, password), { code: 'MFA_REQUIRED' });
    const setup = await beginSetup(enrolling.headers, password);
    assert.deepEqual(Object.keys(setup).sort(), ['enrollmentId', 'expiresAt', 'totpURI']);
    const other = await sessionFor(ADMIN_EMAIL, password);
    await assert.rejects(confirmSetup(other.headers, '123456', setup.enrollmentId), { code: 'CONFLICT' });
    const base32 = new URL(setup.totpURI).searchParams.get('secret')!;
    const bits = [...base32.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => Number.parseInt(byte, 2))).toString('utf8');
    const { code } = await auth.api.generateTOTP({ body: { secret } });
    const { recoveryCodes } = await confirmSetup(enrolling.headers, code, setup.enrollmentId);
    assert.equal(recoveryCodes.length, 10);
    assert.equal(await auth.api.getSession({ headers: other.headers }), null);
    assert.throws(() => checkSession(db, admin, adminSession), { code: 'UNAUTHENTICATED' });
    const proofs = () => db.prepare('SELECT session_id FROM console_mfa_session').all();
    assert.equal(proofs().length, 1);
    const enrollingSessionId = String(proofs()[0].session_id);
    assert.throws(() => checkSession(db, admin, enrollingSessionId), { code: 'MFA_REQUIRED' });
    assert.equal(checkSession(db, admin, enrollingSessionId, true).viewer.hasPendingRecoveryCodes, true);
    assert.ok((await readRecoveryReceipt(admin, enrollingSessionId))?.every((value, index) => value === recoveryCodes[index]));
    async function challenge() {
      const result = await auth.api.signInEmail({ body: {email: ADMIN_EMAIL, password}, asResponse: true });
      assert.equal((await result.json()).twoFactorRedirect, true);
      return new Headers({ cookie: result.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') });
    }
    const pending = await challenge();
    assert.equal(await auth.api.getSession({ headers: pending }), null);
    await verifyChallenge(pending, recoveryCodes[0], 'recovery');
    assert.equal(proofs().length, 2);
    const otherVerifiedSession = String(proofs().find(row => row.session_id !== enrollingSessionId)!.session_id);
    assert.equal(await readRecoveryReceipt(admin, otherVerifiedSession), null);
    await acknowledgeReceipt(admin, otherVerifiedSession);
    assert.equal(checkSession(db, admin, enrollingSessionId, true).viewer.hasPendingRecoveryCodes, true);
    await acknowledgeReceipt(admin, enrollingSessionId);
    assert.equal(await readRecoveryReceipt(admin, enrollingSessionId), null);
    assert.equal(checkSession(db, admin, enrollingSessionId).enabled, true);
    await assert.rejects(verifyChallenge(await challenge(), recoveryCodes[0], 'recovery'), { code: 'INVALID_MFA_CODE' });
  });
});
