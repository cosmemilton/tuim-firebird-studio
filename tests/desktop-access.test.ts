import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { getContext } from '../src/server/auth';
import { authorizeDesktopBrowse } from '../src/server/desktop-access';
import { getExplorerOptions, saveFolderNavigation } from '../src/server/explorer-settings';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

test('unidades locais exigem janela privada, conta única, sessão válida, MFA e opção ativa em cada acesso', async t => {
  const sandbox = mkdtempDisposableSync(path.join(tmpdir(), 'fb-personal-'));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_DATA_DIR = sandbox.path;
  const key = Symbol.for('firebird-console.personal-desktop');
  const { db, auth } = await getContext();
  t.after(() => {
    Reflect.deleteProperty(process, key);
    db.close();
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    sandbox.remove();
  });
  const password = randomUUID();
  const origin = 'http://127.0.0.1:49811';
  await bootstrapAdministrator(password);
  async function login(email: string) {
    const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const cookie = response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    return new Headers({ cookie, origin, 'sec-fetch-site': 'same-origin' });
  }
  const admin = await login(ADMIN_EMAIL);
  const session = await currentSession(admin);
  const issue = (headers = admin, host = 'localhost', port = 3050) => authorizeDesktopBrowse(headers, host, port);
  const forbidden = { code: 'FORBIDDEN' };
  await assert.rejects(issue(), forbidden);
  let check: () => void = () => assert.fail('Era esperada uma autorização');
  Reflect.set(process, key, { origin, issue(verify: () => void) { check = verify; return 'test'; } });
  await assert.rejects(issue(), forbidden);
  await saveFolderNavigation(admin, { enabled: true, password, revision: 0 });
  assert.equal((await getExplorerOptions(admin)).desktopBrowse, true);
  await assert.rejects(issue(new Headers()), { code: 'UNAUTHENTICATED' });
  for (const [name, value] of [['origin', 'http://localhost:49811'], ['sec-fetch-site', 'cross-site']]) {
    const foreign = new Headers(admin);
    foreign.set(name, value);
    await assert.rejects(issue(foreign), forbidden);
  }
  for (const host of ['192.0.2.1', 'localhost.example', 'db.example.test', '127.1']) await assert.rejects(issue(admin, host), forbidden);
  await assert.rejects(issue(admin, 'localhost', 0), forbidden);
  assert.equal(await issue(), 'test');
  check();
  db.exec('UPDATE console_mfa_policy SET required=1');
  assert.throws(check, { code: 'MFA_REQUIRED' });
  await assert.rejects(issue(), { code: 'MFA_REQUIRED' });
  db.exec('UPDATE console_mfa_policy SET required=0');
  await saveFolderNavigation(admin, { enabled: false, password, revision: 1 });
  assert.throws(check, forbidden);
  await saveFolderNavigation(admin, { enabled: true, password, revision: 2 });
  assert.throws(check, forbidden);
  await issue();
  const invitation = await issueInvitation(session.userId, 'operador@example.test', session.sessionId);
  assert.throws(check, forbidden);
  await assert.rejects(issue(), forbidden);
  await acceptInvitation(invitation.token, 'Operador', password);
  const support = await login('operador@example.test');
  await assert.rejects(issue(support), forbidden);
  await assert.rejects(issue(), forbidden);
  for (const account of [admin, support]) {
    const options = await getExplorerOptions(account);
    assert.equal(options.desktopBrowse, undefined);
    assert.equal(options.browseRoot?.label, 'bancos');
  }
});
