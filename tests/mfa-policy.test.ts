import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { checkSession, sessionAccess } from '../src/server/access';
import { temporaryConsole } from './temporary-console';
import {
  ADMIN_EMAIL, acceptInvitation, bootstrapAdministrator, issueInvitation, listFor, revokeFor,
} from '../src/server/membership';
import {
  acknowledgeReceipt, beginSetup, cancelSetup, changePolicy, confirmSetup, currentSession, disableFactor,
} from '../src/server/mfa';

test('MFA pessoal, política da instalação e segurança do cadastro', async t => {
  const { db, auth } = await temporaryConsole(t, 'firebird-console-mfa-policy-');

  const restricted = { code: 'MFA_REQUIRED' };
  const stale = { code: 'CONFLICT' };
  const unauthorized = { code: 'UNAUTHENTICATED' };
  const wrongPassword = { code: 'INVALID_CREDENTIALS' };
  const password = randomUUID();
  const supportPassword = randomUUID();
  const email = 'suporte@example.test';
  const pending = (id: string) => Boolean(db.prepare('SELECT 1 FROM console_mfa_enrollment WHERE user_id=?').get(id));
  const factor = (id: string) => db.prepare('SELECT verified FROM "twoFactor" WHERE userId=?').get(id)?.verified;
  const policy = () => db.prepare('SELECT required FROM console_mfa_policy WHERE id=1').get()!.required;

  async function readCookie(response: unknown) {
    assert.ok(response && typeof response === 'object' && 'headers' in response && response.headers instanceof Headers);
    const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    const headers = new Headers({ cookie });
    return { headers, ...await currentSession(headers) };
  }
  async function signIn(address: string, pass: string) {
    return readCookie(await auth.api.signInEmail({ body: { email: address, password: pass }, returnHeaders: true }));
  }
  async function totp(uri: string) {
    const key = new URL(uri).searchParams.get('secret')!;
    const bits = [...key.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => Number.parseInt(byte, 2))).toString();
    return (await auth.api.generateTOTP({ body: { secret } })).code;
  }
  await bootstrapAdministrator(password);
  const admin = await signIn(ADMIN_EMAIL, password);
  const invite = await issueInvitation(admin.userId, email, admin.sessionId);
  await acceptInvitation(invite.token, 'Pessoa de suporte', supportPassword);
  const support = await signIn(email, supportPassword);
  const other = await signIn(ADMIN_EMAIL, password);

  await t.test('política exige Administrator com MFA ativo e não inicia cadastro por conta própria', async () => {
    await assert.rejects(changePolicy(support.headers, true, supportPassword), { code: 'FORBIDDEN' });
    await assert.rejects(changePolicy(admin.headers, true, password), restricted);
    await assert.rejects(changePolicy(admin.headers, false, password), restricted);
    assert.equal(policy(), 0);
    assert.ok(!pending(admin.userId));
    assert.equal(factor(admin.userId), undefined);
    await assert.rejects(disableFactor(admin.headers, password), stale);
    await assert.rejects(beginSetup(admin.headers, randomUUID()), wrongPassword);
    assert.equal(factor(admin.userId), undefined);
  });

  await t.test('cancelamento exige sessão e nonce, resiste a aba antiga, duplicação e outra conta', async () => {
    const old = await beginSetup(admin.headers, password);
    assert.equal(new URL(old.totpURI).protocol, 'otpauth:');
    assert.equal(new URL(old.totpURI).searchParams.get('issuer'), 'Tuim Firebird Studio');
    assert.ok(old.expiresAt > Date.now() && old.expiresAt <= Date.now() + 300_000);
    const setup = await beginSetup(admin.headers, password);
    assert.ok(old.enrollmentId !== setup.enrollmentId);
    assert.ok(old.totpURI !== setup.totpURI);
    await assert.rejects(cancelSetup(new Headers(), setup.enrollmentId), unauthorized);
    await cancelSetup(support.headers, setup.enrollmentId);
    await cancelSetup(other.headers, setup.enrollmentId);
    await cancelSetup(admin.headers, old.enrollmentId);
    await assert.rejects(confirmSetup(admin.headers, await totp(setup.totpURI), old.enrollmentId), stale);
    await assert.rejects(confirmSetup(other.headers, await totp(setup.totpURI), setup.enrollmentId), stale);
    await assert.rejects(changePolicy(admin.headers, true, password), restricted);
    assert.equal(factor(admin.userId), 0);
    assert.ok(pending(admin.userId));
    await cancelSetup(admin.headers, setup.enrollmentId);
    await cancelSetup(admin.headers, setup.enrollmentId);
    assert.ok(!pending(admin.userId));
    assert.equal(factor(admin.userId), undefined);
    assert.equal((await currentSession(admin.headers)).sessionId, admin.sessionId);
    await assert.rejects(confirmSetup(admin.headers, await totp(setup.totpURI), setup.enrollmentId), stale);
  });

  await t.test('cadastro expirado é descartado com código válido ou com aba fechada', async () => {
    const setup = await beginSetup(admin.headers, password);
    db.prepare('UPDATE console_mfa_enrollment SET expires_at=0 WHERE user_id=?').run(admin.userId);
    await assert.rejects(confirmSetup(admin.headers, await totp(setup.totpURI), setup.enrollmentId), stale);
    await cancelSetup(admin.headers, setup.enrollmentId);
    assert.equal(factor(admin.userId), undefined);
    await beginSetup(admin.headers, password);
    db.prepare('UPDATE console_mfa_enrollment SET expires_at=0 WHERE user_id=?').run(admin.userId);
    for (let i = 0; i < 70 && pending(admin.userId); i++) await wait(100);
    assert.ok(!pending(admin.userId));
    assert.equal(factor(admin.userId), undefined);
  });

  let verified: typeof admin;
  await t.test('legado obrigatório sem MFA bloqueia até Administrator concluir cadastro e confirmar códigos', async () => {
    const issued = await issueInvitation(admin.userId, 'pendente@example.test', admin.sessionId);
    db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
    const guarded = async (owner: typeof admin) => {
      await assert.rejects(changePolicy(owner.headers, false, password), restricted);
      await assert.rejects(listFor(owner.userId, owner.sessionId), restricted);
      await assert.rejects(issueInvitation(owner.userId, 'outra@example.test', owner.sessionId), restricted);
      await assert.rejects(revokeFor(owner.userId, issued.id, owner.sessionId), restricted);
      await assert.rejects(disableFactor(owner.headers, password), restricted);
      assert.equal(policy(), 1);
    };
    assert.ok(sessionAccess(db, admin.userId, admin.sessionId)?.viewer.requiresMfaSetup);
    await guarded(admin);
    await auth.api.signOut({ headers: other.headers });
    await assert.rejects(currentSession(other.headers), unauthorized);
    const first = await beginSetup(admin.headers, password);
    await cancelSetup(admin.headers, first.enrollmentId);
    await guarded(admin);
    const setup = await beginSetup(admin.headers, password);
    await guarded(admin);
    const verify = t.mock.method(auth.api, 'verifyTOTP');
    const { recoveryCodes } = await confirmSetup(admin.headers, await totp(setup.totpURI), setup.enrollmentId);
    assert.equal(recoveryCodes.length, 10);
    verified = await readCookie(await verify.mock.calls[0].result);
    verify.mock.restore();
    await assert.rejects(currentSession(admin.headers), unauthorized);
    assert.ok(!pending(admin.userId));
    assert.equal(factor(admin.userId), 1);
    assert.ok(checkSession(db, verified.userId, verified.sessionId, true).viewer.hasPendingRecoveryCodes);
    await guarded(verified);
    await cancelSetup(verified.headers, setup.enrollmentId);
    assert.equal(factor(admin.userId), 1);
    await acknowledgeReceipt(verified.userId, verified.sessionId);
    assert.ok(checkSession(db, verified.userId, verified.sessionId).enabled);
    await assert.rejects(disableFactor(verified.headers, password), restricted);
    await assert.rejects(changePolicy(verified.headers, false, randomUUID()), wrongPassword);
    await changePolicy(verified.headers, false, password);
    assert.equal(policy(), 0);
    assert.equal(factor(admin.userId), 1);
    await listFor(verified.userId, verified.sessionId);
  });

  await t.test('política não ativa fator pessoal e só sua revogação permite desativar com senha e rotação de sessão', async () => {
    await changePolicy(verified.headers, true, password);
    assert.equal(policy(), 1);
    assert.equal(factor(support.userId), undefined);
    assert.ok(!pending(support.userId));
    assert.throws(() => checkSession(db, support.userId, support.sessionId), restricted);
    const registration = await beginSetup(support.headers, supportPassword);
    await cancelSetup(support.headers, registration.enrollmentId);
    assert.throws(() => checkSession(db, support.userId, support.sessionId), restricted);
    await assert.rejects(disableFactor(verified.headers, password), restricted);
    await changePolicy(verified.headers, false, password);
    assert.ok(!checkSession(db, support.userId, support.sessionId).enabled);
    await assert.rejects(disableFactor(verified.headers, randomUUID()), wrongPassword);
    assert.equal(factor(admin.userId), 1);
    // Simulate the policy becoming mandatory while the provider hashes the current password.
    const verifier = (await auth.$context).password;
    const original = verifier.verify;
    const race = t.mock.method(verifier, 'verify', async (input: Parameters<typeof original>[0]) => {
      const valid = await original(input);
      db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
      return valid;
    });
    try {
      await assert.rejects(disableFactor(verified.headers, password), restricted);
      assert.equal(factor(admin.userId), 1);
      assert.ok(checkSession(db, verified.userId, verified.sessionId).enabled);
    } finally { race.mock.restore(); }
    await changePolicy(verified.headers, false, password);
    const disable = t.mock.method(auth.api, 'disableTwoFactor');
    await disableFactor(verified.headers, password);
    const renewed = await readCookie(await disable.mock.calls[0].result);
    disable.mock.restore();
    await assert.rejects(currentSession(verified.headers), unauthorized);
    assert.equal(renewed.userId, admin.userId);
    assert.ok(!checkSession(db, renewed.userId, renewed.sessionId).enabled);
    assert.equal(factor(admin.userId), undefined);
    await assert.rejects(changePolicy(renewed.headers, true, password), restricted);
    assert.ok(await signIn(ADMIN_EMAIL, password));
  });
});
