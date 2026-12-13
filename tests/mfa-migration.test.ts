import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { betterAuth } from 'better-auth';
import { getMigrations } from 'better-auth/db/migration';
import { getContext } from '../src/server/auth';
import { sessionAccess } from '../src/server/access';
import { memberFor } from '../src/server/membership';
import { startEnrollmentCleanup } from '../src/server/mfa-enrollment';
import { initConsoleTables, openStorage } from '../src/server/storage';

test('a migração de uma instalação anterior conserva a conta local e permite cadastrar o MFA', async (t) => {
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  const directory = mkdtempSync(join(tmpdir(), 'firebird-console-upgrade-'));
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  });

  const legacy = openStorage();
  const password = randomBytes(24).toString('hex');
  const email = 'administrator@console.invalid';
  let originalId: string;
  let existingCookies: string;
  try {
    const auth = betterAuth({ database: legacy.db, secret: legacy.secret,
      baseURL: 'http://localhost:3000', emailAndPassword: { enabled: true },
      advanced: { cookiePrefix: 'firebird-console', useSecureCookies: process.env.NODE_ENV === 'production' } });
    await (await getMigrations(auth.options)).runMigrations();
    const signup = await auth.api.signUpEmail({ body: { name: 'Administrator', email, password }, returnHeaders: true });
    originalId = signup.response.user.id;
    existingCookies = signup.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ');
    // These installations predate both the policy table and Better Auth's MFA fields.
    legacy.db.exec('CREATE TABLE console_member (user_id TEXT PRIMARY KEY REFERENCES user(id), role TEXT NOT NULL)');
    legacy.db.prepare('INSERT INTO console_member (user_id,role) VALUES (?,?)').run(originalId, 'admin');
    assert.ok(legacy.db.prepare("PRAGMA table_info('user')").all().every(row => row.name !== 'twoFactorEnabled'));
  } finally { legacy.db.close(); }

  const migrated = await getContext();
  try {
    const previousSession = await migrated.auth.api.getSession({ headers: new Headers({cookie: existingCookies}) });
    assert.ok(previousSession);
    assert.equal(sessionAccess(migrated.db, originalId, previousSession.session.id)?.required, false);
    const signedIn = await migrated.auth.api.signInEmail({ body: {email, password} });
    assert.equal(signedIn.user.id, originalId);
    assert.equal(memberFor(migrated.db, originalId)?.role, 'admin');
    assert.ok(!signedIn.user.twoFactorEnabled);
    const enabled = migrated.db.prepare("PRAGMA table_info('user')").all().find(row => row.name === 'twoFactorEnabled');
    assert.ok(enabled);
  } finally { migrated.db.close(); }
});

test('migração de cadastro legado descarta só segredos pendentes e tolera a escrita da versão anterior', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE "user" (id TEXT PRIMARY KEY, twoFactorEnabled INTEGER);
    CREATE TABLE "session" (id TEXT PRIMARY KEY, userId TEXT, expiresAt TEXT);
    CREATE TABLE "twoFactor" (userId TEXT PRIMARY KEY, verified INTEGER);
    CREATE TABLE console_mfa_enrollment (
      user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES "session"(id) ON DELETE CASCADE
    );
    INSERT INTO "user" VALUES ('active',1),('pending',NULL),('orphan',0),('protected',1),('verified',0);
    INSERT INTO "session" SELECT id,id,datetime('now','+1 day') FROM "user";
    INSERT INTO "twoFactor" VALUES ('active',1),('pending',0),('orphan',0),('protected',0),('verified',1);
    INSERT INTO console_mfa_enrollment VALUES ('active','active'),('pending','pending');
  `);
  initConsoleTables(db);
  initConsoleTables(db);
  startEnrollmentCleanup(db, new Set());
  assert.deepEqual(db.prepare('SELECT userId FROM "twoFactor" ORDER BY userId').all().map(r => r.userId),
    ['active', 'protected', 'verified']);
  assert.equal(db.prepare('SELECT 1 FROM console_mfa_enrollment').get(), undefined);
  db.exec("INSERT INTO console_mfa_enrollment(user_id,session_id) VALUES ('pending','pending')");
  const fallback = db.prepare('SELECT nonce_hash,expires_at FROM console_mfa_enrollment').get();
  assert.equal(fallback?.nonce_hash, null);
  assert.equal(fallback?.expires_at, null);
});
