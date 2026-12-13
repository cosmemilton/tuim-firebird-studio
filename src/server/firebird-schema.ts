import type { DatabaseSync } from 'node:sqlite';

export function initFirebirdConnections(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_firebird_connection (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES console_member(user_id) ON DELETE CASCADE,
      scope TEXT NOT NULL CHECK(scope IN ('personal','shared')), revision INTEGER NOT NULL DEFAULT 1,
      name TEXT NOT NULL, environment TEXT NOT NULL, host TEXT NOT NULL,
      port INTEGER NOT NULL CHECK(port BETWEEN 1 AND 65535), database_path TEXT NOT NULL,
      role_name TEXT NOT NULL, charset TEXT NOT NULL,
      client_key TEXT NOT NULL REFERENCES console_firebird_client(key) ON DELETE RESTRICT
    );
    CREATE INDEX IF NOT EXISTS console_fb_connection_owner ON console_firebird_connection(owner_id);
    CREATE TABLE IF NOT EXISTS console_firebird_grant (
      connection_id TEXT NOT NULL REFERENCES console_firebird_connection(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES console_member(user_id) ON DELETE CASCADE,
      PRIMARY KEY(connection_id,user_id)
    );
    CREATE INDEX IF NOT EXISTS console_fb_grant_user ON console_firebird_grant(user_id);
    CREATE TABLE IF NOT EXISTS console_firebird_credential (
      connection_id TEXT NOT NULL REFERENCES console_firebird_connection(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES console_member(user_id) ON DELETE CASCADE,
      username TEXT NOT NULL, password_ciphertext TEXT NOT NULL,
      PRIMARY KEY(connection_id,user_id)
    );
    CREATE TRIGGER IF NOT EXISTS console_fb_revoke_credential AFTER DELETE ON console_firebird_grant
    BEGIN
      DELETE FROM console_firebird_credential WHERE connection_id=OLD.connection_id AND user_id=OLD.user_id;
    END;
    CREATE TABLE IF NOT EXISTS console_saved_query (
      id TEXT PRIMARY KEY NOT NULL,
      connection_id TEXT NOT NULL REFERENCES console_firebird_connection(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES console_member(user_id) ON DELETE CASCADE,
      name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 80),
      name_key TEXT NOT NULL,
      sql_ciphertext TEXT NOT NULL,
      UNIQUE(connection_id, user_id, name_key)
    );
    CREATE INDEX IF NOT EXISTS console_saved_query_user ON console_saved_query(user_id);
  `);
}
