import type { DatabaseSync } from 'node:sqlite';

export function initExplorerSettings(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS console_explorer_settings (
      id INTEGER PRIMARY KEY CHECK (id=1),
      enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
      host TEXT NOT NULL DEFAULT '', port INTEGER NOT NULL DEFAULT 3050,
      root TEXT NOT NULL DEFAULT '', database_root TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL DEFAULT 0
    );
    INSERT OR IGNORE INTO console_explorer_settings(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS console_firebird_client (
      key TEXT PRIMARY KEY, name TEXT NOT NULL, path TEXT NOT NULL
    );
    INSERT OR IGNORE INTO console_firebird_client VALUES('default','Padrão da instalação','');
  `);
}

export function hasFirebirdClient(db: DatabaseSync, key: string) {
  return !!db.prepare('SELECT 1 FROM console_firebird_client WHERE key=?').get(key);
}
