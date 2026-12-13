import { copyFileSync, constants, chmodSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';

const [destination, ...rest] = process.argv.slice(2);
if (!destination || rest.length) {
  console.error('Uso: npm run backup -- <pasta-nova>');
  process.exitCode = 1;
} else {
  const source = resolve(process.env.FIREBIRD_CONSOLE_DATA_DIR || 'data');
  const target = resolve(destination);
  let db;
  try {
    const key = join(source, 'installation.key');
    if (!/^[a-zA-Z0-9_-]{64}$/.test(readFileSync(key, 'utf8'))) throw new Error('invalid-key');
    db = new DatabaseSync(join(source, 'console.sqlite'), { readOnly: true });
    if (!db.prepare("SELECT 1 FROM console_member WHERE role='admin'").get()) throw new Error('not-installed');
    mkdirSync(target, { mode: 0o700 }); // Must be an unused destination.
    const snapshot = join(target, 'console.sqlite');
    await backup(db, snapshot);
    if (process.platform !== 'win32') chmodSync(snapshot, 0o600);
    const verification = new DatabaseSync(snapshot, { readOnly: true });
    try {
      if (verification.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('integrity');
    } finally { verification.close(); }
    copyFileSync(key, join(target, 'installation.key'), constants.COPYFILE_EXCL);
    console.log('Backup concluído e integridade do catálogo verificada.');
  } catch {
    console.error('Falha ao criar o backup. Verifique a instalação, o acesso aos arquivos e se o destino é uma pasta nova. Descarte qualquer cópia incompleta.');
    process.exitCode = 1;
  } finally { db?.close(); }
}
