import type { DatabaseSync } from 'node:sqlite';

// O recarregamento de módulos pode manter aberto o SQLite de uma versão anterior.
const initialized = new WeakSet<DatabaseSync>();

export function ensureMailTables(db: DatabaseSync) {
  if (!initialized.has(db)) initMailTables(db);
}

export function initMailTables(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_mail_log (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('invite','reset','password_changed')),
      recipient TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','accepted','failed','uncertain')),
      reason TEXT CHECK (reason IN ('disabled','config','rejected','connection','unconfirmed')),
      at INTEGER NOT NULL, invitation_id TEXT REFERENCES console_invitation(id) ON DELETE SET NULL,
      retry_of TEXT UNIQUE REFERENCES console_mail_log(id) ON DELETE SET NULL
    );
    CREATE INDEX IF NOT EXISTS console_mail_log_newest ON console_mail_log(at DESC,id DESC);
    CREATE INDEX IF NOT EXISTS console_mail_log_invitation ON console_mail_log(invitation_id,at DESC);
    -- Um único marcador sobrevive à retenção do log, sem destinatário, data ou mensagem.
    CREATE TABLE IF NOT EXISTS console_mail_accepted (
      id INTEGER PRIMARY KEY CHECK(id=1)
    );
    CREATE TRIGGER IF NOT EXISTS console_mail_record_acceptance
    AFTER UPDATE OF status ON console_mail_log WHEN NEW.status='accepted'
    BEGIN
      INSERT OR IGNORE INTO console_mail_accepted(id) VALUES (1);
    END;
    INSERT OR IGNORE INTO console_mail_accepted(id)
      SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM console_mail_accepted)
        AND (EXISTS (SELECT 1 FROM console_mail_log WHERE status='accepted')
          OR EXISTS (SELECT 1 FROM console_invitation_delivery WHERE sent_at IS NOT NULL));
    CREATE TABLE IF NOT EXISTS console_password_reset (
      hash TEXT PRIMARY KEY, user_id TEXT NOT NULL UNIQUE REFERENCES console_member(user_id) ON DELETE CASCADE,
      email TEXT NOT NULL COLLATE NOCASE, expires_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS console_password_reset_expiry ON console_password_reset(expires_at);
    CREATE TABLE IF NOT EXISTS console_mail_limit (
      bucket TEXT PRIMARY KEY, attempts INTEGER NOT NULL, until_ms INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS console_invitation_email_proof (
      token_hash TEXT PRIMARY KEY REFERENCES console_invitation_alias(token_hash) ON DELETE CASCADE
    );
  `);
  if (!db.isTransaction) initialized.add(db);
}
