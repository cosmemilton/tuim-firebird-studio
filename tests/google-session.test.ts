import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { checkSession } from '../src/server/access';
import { temporaryConsole } from './temporary-console';
import { authorizeGoogleLink, finishGoogleLink, finishGoogleLogin, getGoogleLinkedAccount, type GoogleIdentity } from '../src/server/google-session';
import { getGoogleProviderConfig, saveGoogleSettings } from '../src/server/google-settings';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { beginSetup, confirmSetup, currentSession, verifyChallenge } from '../src/server/mfa';

const anonymous = new Headers();
const denied = { code: 'FORBIDDEN' };
const claims = (email: string, extra: Partial<GoogleIdentity> = {}): GoogleIdentity =>
  ({ subject: randomUUID(), email, emailVerified: true, ...extra });

function requestCookies(headers: Headers) {
  return new Headers({ cookie: headers.getSetCookie().map(cookie => cookie.split(';')[0]).join('; ') });
}

test('identidade Google, convites, MFA e sessão local', async t => {
  const { db, auth } = await temporaryConsole(t, 'firebird-console-google-session-');
  const password = randomUUID();
  await bootstrapAdministrator(password);
  async function local(email: string) {
    const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    return requestCookies(res.headers);
  }
  const administrator = await local(ADMIN_EMAIL);
  const admin = await currentSession(administrator);
  await saveGoogleSettings(administrator, { enabled: true, clientId: 'console.apps.googleusercontent.com', clientSecret: randomUUID(), password });
  const revision = (await getGoogleProviderConfig())!.revision;
  async function activate(email: string) {
    const invitation = await issueInvitation(admin.userId, email, admin.sessionId);
    await acceptInvitation(invitation.token, 'Usuário de suporte', password);
  }
  const gmail = claims('First.Team@gmail.com');
  const workspace = claims('team@example.test', { hostedDomain: 'example.test' });
  const external = claims('outside@example.test');
  const competing = claims('competing@gmail.com');
  for (const identity of [gmail, workspace, external, competing]) await activate(identity.email);
  const totalUsers = () => Number(db.prepare('SELECT COUNT(*) AS n FROM "user"').get()!.n);
  const initialCount = totalUsers();
  await t.test('primeiro vínculo automático exige membro ativo e e-mail de titularidade Google', async () => {
    await issueInvitation(admin.userId, 'pending@gmail.com', admin.sessionId);
    for (const invalid of [claims('unknown@gmail.com'), claims('pending@gmail.com'), claims(ADMIN_EMAIL, { hostedDomain: 'console.invalid' }), { ...gmail, emailVerified: false }, external]) {
      await assert.rejects(finishGoogleLogin(anonymous, invalid, revision), denied);
    }
    for (const identity of [gmail, workspace]) {
      const signed = await finishGoogleLogin(anonymous, identity, revision);
      assert.equal(signed.challengeRequired, false);
      const h = requestCookies(signed.headers);
      const ids = await currentSession(h);
      assert.equal(checkSession(db, ids.userId, ids.sessionId).viewer.role, 'support');
      assert.equal((await getGoogleLinkedAccount(h))?.email, identity.email.toLowerCase());
      await assert.rejects(finishGoogleLogin(h, identity, revision), { code: 'CONFLICT' });
    }
    // Changes of address follow the subject. A different subject cannot claim this membership.
    const moved = await finishGoogleLogin(anonymous, { ...gmail, email: 'renamed@gmail.com' }, revision);
    assert.equal((await getGoogleLinkedAccount(requestCookies(moved.headers)))?.email, 'renamed@gmail.com');
    await assert.rejects(finishGoogleLogin(anonymous, claims(gmail.email), revision), denied);
    const races = await Promise.allSettled([competing, claims(competing.email)].map(identity => finishGoogleLogin(anonymous, identity, revision)));
    assert.equal(races.filter(result => result.status === 'fulfilled').length, 1);
    const sessions = db.prepare('SELECT COUNT(*) AS n FROM "session" s JOIN "user" u ON s.userId=u.id WHERE u.email=?').get(competing.email);
    assert.equal(Number(sessions?.n), 1);
    assert.equal(totalUsers(), initialCount);
  });

  await t.test('vínculo explícito exige senha e o mesmo usuário e sessão no retorno', async () => {
    const first = await local(external.email);
    await assert.rejects(authorizeGoogleLink(first, 'senha incorreta'), { code: 'INVALID_CREDENTIALS' });
    const confirmed = await authorizeGoogleLink(first, password);
    await assert.rejects(finishGoogleLink(await local(external.email), confirmed, external, revision), denied);
    await assert.rejects(finishGoogleLink(administrator, confirmed, external, revision), denied);
    await assert.rejects(finishGoogleLink(first, confirmed, workspace, revision), denied);
    await finishGoogleLink(first, confirmed, external, revision);
    assert.ok(!(await finishGoogleLogin(anonymous, external, revision)).challengeRequired);
    const adminGoogle = claims('owner@example.test');
    await finishGoogleLink(administrator, await authorizeGoogleLink(administrator, password), adminGoogle, revision);
    const signed = await finishGoogleLogin(anonymous, adminGoogle, revision);
    const id = await currentSession(requestCookies(signed.headers));
    assert.equal(checkSession(db, id.userId, id.sessionId).viewer.role, 'admin');
    assert.equal(totalUsers(), initialCount);
  });

  await t.test('política obrigatória bloqueia a matrícula pendente; com fator inscrito o Google só emite desafio', async () => {
    db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
    const logged = await finishGoogleLogin(anonymous, workspace, revision);
    const h = requestCookies(logged.headers);
    const member = await currentSession(h);
    assert.throws(() => checkSession(db, member.userId, member.sessionId), { code: 'MFA_REQUIRED' });
    await assert.rejects(authorizeGoogleLink(h, password), { code: 'MFA_REQUIRED' });
    const enrollment = await beginSetup(h, password);
    const key = new URL(enrollment.totpURI).searchParams.get('secret')!;
    const bits = [...key.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2))).toString();
    const { code } = await auth.api.generateTOTP({ body: { secret } });
    const { recoveryCodes } = await confirmSetup(h, code, enrollment.enrollmentId);
    const sessions = () => Number(db.prepare('SELECT COUNT(*) AS n FROM "session" WHERE userId=?').get(member.userId)!.n);
    const before = sessions();
    const challenge = await finishGoogleLogin(anonymous, workspace, revision);
    assert.equal(challenge.challengeRequired, true);
    assert.equal(sessions(), before);
    const requested = requestCookies(challenge.headers);
    assert.equal(await auth.api.getSession({ headers: requested }), null);
    await verifyChallenge(requested, code, 'totp');
    assert.equal(sessions(), before + 1);
    const recovery = await finishGoogleLogin(anonymous, workspace, revision);
    await verifyChallenge(requestCookies(recovery.headers), recoveryCodes[0], 'recovery');
    const repeat = await finishGoogleLogin(anonymous, workspace, revision);
    await assert.rejects(verifyChallenge(requestCookies(repeat.headers), recoveryCodes[0], 'recovery'), { code: 'INVALID_MFA_CODE' });
    const waiting = await finishGoogleLogin(anonymous, workspace, revision);
    db.prepare('UPDATE console_google_settings SET enabled=0,revision=revision+1').run();
    await assert.rejects(verifyChallenge(requestCookies(waiting.headers), recoveryCodes[1], 'recovery'), denied);
    await assert.rejects(finishGoogleLogin(anonymous, gmail, revision), denied);
    assert.ok(await auth.api.getSession({ headers: await local(external.email) }));
  });
});
