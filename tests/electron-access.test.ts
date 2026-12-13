import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { NextRequest } from 'next/server';
import { runAction } from '../src/actions/_run';
import { GET as googleCallback } from '../src/app/login/google/callback/route';
import { checkSession, sessionAccess } from '../src/server/access';
import { getContext } from '../src/server/auth';
import { initializeDesktop } from '../src/server/desktop-setup';
import { isElectronDesktop } from '../src/server/electron-mode';
import { authorizedRecord, getFirebirdExplorer, saveFirebirdConnection } from '../src/server/firebird-connections';
import { ADMIN_EMAIL, acceptInvitation, isInstalled, issueInvitation, listFor } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

const mode = Symbol.for('firebird-console.electron');
const origin = 'http://127.0.0.1:47891';
const forbidden = { code: 'FORBIDDEN' };

test('Electron bloqueia as ações web e o callback OAuth antes de executar o serviço', async t => {
  t.after(() => { Reflect.deleteProperty(process, mode); });
  const webOnly = [
    'invitation.create', 'invitation.create.send', 'invitation.send', 'invitation.link', 'invitation.accept', 'invitation.revoke',
    'google.login', 'google.link', 'google.link.status', 'google.settings.read', 'google.settings.save',
    'smtp.settings.read', 'smtp.settings.save', 'mail.history.read', 'mail.history.retry',
    'auth.password.request', 'auth.password.replace', 'mfa.state', 'mfa.begin', 'mfa.cancel', 'mfa.disable', 'mfa.confirm',
    'mfa.recovery.read', 'mfa.recovery.acknowledge', 'mfa.verify', 'mfa.policy', 'explorer.navigation.save',
  ] as const;
  let executed = 0;
  const action = async () => ++executed;
  assert.equal((await runAction('desktop.initialize', action)).ok, false);
  Reflect.set(process, mode, 'true');
  assert.equal(isElectronDesktop(), false);
  Reflect.set(process, mode, true);
  for (const name of webOnly) {
    const result = await runAction(name, action);
    assert.equal(!result.ok && result.error.code, 'FORBIDDEN', name);
  }
  assert.equal(executed, 0);
  assert.equal((await googleCallback(new NextRequest(origin + '/login/google/callback'))).status, 404);
  for (const name of ['auth.login', 'auth.logout', 'console.state', 'desktop.initialize', 'explorer.browse', 'firebird.connections.read'] as const) {
    assert.ok((await runAction(name, action)).ok);
  }
  Reflect.deleteProperty(process, mode);
  for (const name of webOnly) assert.ok((await runAction(name, action)).ok);
});

test('primeira abertura é local, atômica e exclusiva do Administrator mesmo com outras sessões', async t => {
  const folder = mkdtempDisposableSync(join(tmpdir(), 'fb-electron-test-'));
  const previous = { FIREBIRD_CONSOLE_DATA_DIR: process.env.FIREBIRD_CONSOLE_DATA_DIR, FIREBIRD_CONSOLE_URL: process.env.FIREBIRD_CONSOLE_URL };
  process.env.FIREBIRD_CONSOLE_DATA_DIR = folder.path;
  process.env.FIREBIRD_CONSOLE_URL = origin;
  const { auth, db } = await getContext();
  t.after(() => {
    db.close();
    Reflect.deleteProperty(process, mode);
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    folder.remove();
  });
  const headers = new Headers({ origin, 'sec-fetch-site': 'same-origin' });
  const password = randomUUID();
  const initialize = () => initializeDesktop(headers, password, password);
  await assert.rejects(initialize(), forbidden);
  Reflect.set(process, mode, true);
  for (const wrong of [new Headers(), new Headers({ origin, 'sec-fetch-site': 'cross-site' }),
    new Headers({ origin: 'http://127.0.0.1:47892', 'sec-fetch-site': 'same-origin' })]) {
    await assert.rejects(initializeDesktop(wrong, password, password), forbidden);
  }
  const invalid = { code: 'VALIDATION' };
  for (const value of ['curta', ' '.repeat(14), 'x'.repeat(129)]) {
    await assert.rejects(initializeDesktop(headers, value, value), invalid);
  }
  await assert.rejects(initializeDesktop(headers, password, randomUUID()), invalid);
  assert.equal(await isInstalled(), false);
  const results = await Promise.allSettled([initialize(), initialize()]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.filter(r => r.status === 'rejected' && r.reason.code === 'CONFLICT').length, 1);
  assert.equal(await isInstalled(), true);
  assert.equal(db.prepare('SELECT count(*) AS n FROM "session"').get()?.n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM "user"').get()?.n, 1);
  const replacement = randomUUID();
  await assert.rejects(initializeDesktop(headers, replacement, replacement), { code: 'CONFLICT' });
  async function login(email: string) {
    const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    return new Headers({ cookie });
  }
  const admin = await login(ADMIN_EMAIL);
  const session = await currentSession(admin);
  assert.equal(checkSession(db, session.userId, session.sessionId).viewer.role, 'admin');
  const supportEmail = 'support@example.test';
  const invite = () => issueInvitation(session.userId, supportEmail, session.sessionId);
  await assert.rejects(invite(), forbidden);
  await assert.rejects(listFor(session.userId, session.sessionId), forbidden);
  const local = { name: 'Teste', environment: '', scope: 'personal' as const, host: 'localhost', port: 3050,
    database: 'DEMO', role: '', charset: 'UTF8', clientKey: 'default', shareUserIds: [] };
  const personal = await saveFirebirdConnection(admin, local);
  const shared = { ...local, scope: 'shared' as const, name: 'Compartilhada' };
  await assert.rejects(saveFirebirdConnection(admin, shared), forbidden);

  // Simule uma sessão de suporte válida na web antes de testar a restrição da edição desktop.
  Reflect.deleteProperty(process, mode);
  const invitation = await invite();
  Reflect.set(process, mode, true);
  await assert.rejects(acceptInvitation(invitation.token, 'Operador', password), forbidden);
  Reflect.deleteProperty(process, mode);
  await acceptInvitation(invitation.token, 'Operador', password);
  const support = await login(supportEmail);
  const account = await currentSession(support);
  const hidden = await saveFirebirdConnection(admin, { ...shared, shareUserIds: [account.userId] });
  assert.equal((await getFirebirdExplorer(support)).connections.length, 1);
  Reflect.set(process, mode, true);
  assert.equal(sessionAccess(db, account.userId, account.sessionId), null);
  await assert.rejects(getFirebirdExplorer(support), { code: 'UNAUTHENTICATED' });
  const count = () => db.prepare('SELECT count(*) AS n FROM "session"').get()?.n;
  const before = count();
  const attempt = await auth.api.signInEmail({ body: { email: supportEmail, password }, asResponse: true });
  assert.equal(attempt.ok, false);
  assert.equal(count(), before);
  const explorer = await getFirebirdExplorer(admin);
  assert.deepEqual(explorer.users, []);
  assert.deepEqual(explorer.connections.map(c => c.id), [personal.id]);
  assert.throws(() => authorizedRecord(db, session, hidden.id, hidden.revision), { code: 'NOT_FOUND' });
});
