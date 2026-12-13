import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { initExplorerSettings } from './explorer-settings-schema';
import { initMailTables } from './mail-schema';
import { initFirebirdConnections } from './firebird-schema';

/** Exclusive creation prevents two application processes from generating different keys. */
function installationKey(dir: string): string {
  const path = join(dir, 'installation.key');
  if (!existsSync(path)) {
    if (existsSync(join(dir, 'console.sqlite'))) throw new Error('Catálogo existente sem a chave de instalação. Restaure a chave original.');
    try {
      writeFileSync(path, randomBytes(48).toString('base64url'), { flag: 'wx', mode: 0o600, flush: true });
    } catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
  let key = readFileSync(path, 'utf8').trim();
  // Only a concurrent first write may briefly expose an empty file; never replace a damaged key.
  for (let attempt = 0; key === '' && attempt < 4; attempt++) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    key = readFileSync(path, 'utf8').trim();
  }
  if (!/^[A-Za-z0-9_-]{64}$/.test(key)) throw new Error('Chave de instalação inválida. Restaure a chave original do backup.');
  return key;
}

export function consoleDataDirectory() {
  return resolve(process.env.FIREBIRD_CONSOLE_DATA_DIR || 'data');
}

export function openStorage() {
  const directory = consoleDataDirectory();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const secret = installationKey(directory);
  const path = join(directory, 'console.sqlite');
  const db = new DatabaseSync(path);
  if (process.platform !== 'win32') chmodSync(path, 0o600);
  db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;');
  return { db, secret };
}

export function initConsoleTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_member (
      user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('admin','support'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS console_initial_admin ON console_member(role) WHERE role='admin';
    CREATE TABLE IF NOT EXISTS console_invitation (
      id TEXT PRIMARY KEY, email TEXT NOT NULL COLLATE NOCASE,
      token_hash TEXT NOT NULL UNIQUE, expires_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL, used_at INTEGER, revoked_at INTEGER,
      issued_by TEXT NOT NULL REFERENCES console_member(user_id)
    );
    CREATE INDEX IF NOT EXISTS console_invite_email ON console_invitation(email);
    CREATE TABLE IF NOT EXISTS console_invitation_alias (
      token_hash TEXT PRIMARY KEY, invitation_id TEXT NOT NULL REFERENCES console_invitation(id) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS console_invitation_alias_owner ON console_invitation_alias(invitation_id);
    CREATE TABLE IF NOT EXISTS console_invitation_delivery (
      invitation_id TEXT PRIMARY KEY REFERENCES console_invitation(id) ON DELETE CASCADE,
      attempt_id TEXT NOT NULL, attempts INTEGER NOT NULL, started_at INTEGER NOT NULL,
      completed_at INTEGER, sent_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS console_smtp_settings (
      id INTEGER PRIMARY KEY CHECK (id=1),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
      host TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 587 CHECK (port BETWEEN 1 AND 65535),
      security TEXT NOT NULL DEFAULT 'starttls' CHECK (security IN ('starttls','tls','plain')),
      sender_name TEXT NOT NULL DEFAULT '', sender_email TEXT NOT NULL DEFAULT '',
      username TEXT NOT NULL DEFAULT '', password_ciphertext TEXT NOT NULL DEFAULT '',
      CHECK (security<>'plain' OR (username='' AND password_ciphertext=''))
    );
    INSERT OR IGNORE INTO console_smtp_settings(id) VALUES (1);
    CREATE TABLE IF NOT EXISTS console_login_limit (
      bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, until_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS console_mfa_policy (
      id INTEGER PRIMARY KEY CHECK (id=1), required INTEGER NOT NULL CHECK (required IN (0,1))
    );
    INSERT OR IGNORE INTO console_mfa_policy(id, required) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS console_mfa_session (
      session_id TEXT PRIMARY KEY REFERENCES "session"(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS console_mfa_recovery_receipt (
      session_id TEXT PRIMARY KEY REFERENCES console_mfa_session(session_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS console_mfa_enrollment (
      user_id TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL REFERENCES "session"(id) ON DELETE CASCADE,
      nonce_hash TEXT, expires_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS console_google_settings (
      id INTEGER PRIMARY KEY CHECK (id=1),
      enabled INTEGER NOT NULL CHECK (enabled IN (0,1)),
      client_id TEXT NOT NULL DEFAULT '',
      secret_ciphertext TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO console_google_settings(id, enabled) VALUES (1, 0);
    CREATE TABLE IF NOT EXISTS console_google_identity (
      user_id TEXT PRIMARY KEY REFERENCES console_member(user_id) ON DELETE CASCADE,
      subject TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS console_google_flow (
      state_hash TEXT PRIMARY KEY, binding_hash TEXT NOT NULL, nonce TEXT NOT NULL,
      verifier TEXT NOT NULL, user_id TEXT, session_id TEXT, revision INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      CHECK ((user_id IS NULL) = (session_id IS NULL))
    );
    CREATE INDEX IF NOT EXISTS console_google_expiry ON console_google_flow(expires_at);
  `);
  // Nullable so the previous release can still write its two-column rows on rollback.
  const enrollment = db.prepare("PRAGMA table_info('console_mfa_enrollment')").all();
  if (!enrollment.some(c => c.name === 'nonce_hash')) db.exec('ALTER TABLE console_mfa_enrollment ADD COLUMN nonce_hash TEXT');
  if (!enrollment.some(c => c.name === 'expires_at')) db.exec('ALTER TABLE console_mfa_enrollment ADD COLUMN expires_at INTEGER');
  initMailTables(db);
  initExplorerSettings(db);
  initFirebirdConnections(db);
}

/** Synchronous section only. Never hold the write transaction across an await. */
export function transaction<T>(db: DatabaseSync, operation: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try { const result = operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
