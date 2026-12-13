import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getContext } from '../src/server/auth';
import { assertGoogleRevision, getGoogleProviderConfig, getGoogleSettings, saveGoogleSettings } from '../src/server/google-settings';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

test('só o Administrator configura o Google e o segredo permanece cifrado e fora do retorno', async (t) => {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'firebird-console-google-settings-'));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory.path;
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    directory.remove();
  });
  const { auth, db } = await getContext();
  try {
    async function login(email: string, password: string) {
      const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
      const headers = new Headers({ cookie: response.headers.getSetCookie().map(c => c.split(';', 1)[0]).join('; ') });
      return { headers, ...await currentSession(headers) };
    }
    const password = randomUUID();
    await bootstrapAdministrator(password);
    const admin = await login(ADMIN_EMAIL, password);
    const clientSecret = randomBytes(32).toString('base64url');
    const input = {enabled: true, clientId: 'test.apps.googleusercontent.com', clientSecret, password};
    assert.equal(await getGoogleProviderConfig(), null);
    await assert.rejects(saveGoogleSettings(admin.headers, {...input, password: randomUUID()}), {code:'INVALID_CREDENTIALS'});
    const settings = await saveGoogleSettings(admin.headers, input);
    assert.deepEqual(settings, {enabled: true, clientId: input.clientId, hasClientSecret: true,
      redirectUri: new URL('/login/google/callback', process.env.FIREBIRD_CONSOLE_URL || 'http://localhost:3000').href});
    const encrypted = db.prepare('SELECT secret_ciphertext AS value FROM console_google_settings').get()!.value;
    assert.ok(typeof encrypted === 'string' && !encrypted.includes(clientSecret));
    const provider = await getGoogleProviderConfig();
    assert.ok(provider && provider.clientSecret === clientSecret);
    const revokedRevision = provider.revision;
    await assert.rejects(saveGoogleSettings(admin.headers, {...input, clientId:'other', clientSecret:''}), {code:'VALIDATION'});
    await saveGoogleSettings(admin.headers, {...input, enabled:false, clientSecret:''});
    assert.equal(await getGoogleProviderConfig(), null);
    await saveGoogleSettings(admin.headers, {...input, clientSecret:''});
    assert.ok((await getGoogleProviderConfig())?.clientSecret === clientSecret);
    assert.throws(() => assertGoogleRevision(db, revokedRevision), {code:'FORBIDDEN'});

    const email = 'suporte@example.test';
    const memberPassword = randomUUID();
    const invite = await issueInvitation(admin.userId, email, admin.sessionId);
    await acceptInvitation(invite.token, 'Suporte', memberPassword);
    const support = await login(email, memberPassword);
    await assert.rejects(getGoogleSettings(support.headers), {code:'FORBIDDEN'});
    await assert.rejects(saveGoogleSettings(support.headers, {...input, password:memberPassword}), {code:'FORBIDDEN'});
  } finally { db.close(); }
});
