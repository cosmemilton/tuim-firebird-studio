import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { finishMailLog, startMailLog } from '../src/server/mail-history';
import { initConsoleTables, transaction } from '../src/server/storage';

const hasAcceptance = (db: DatabaseSync) =>
  Boolean(db.prepare('SELECT 1 FROM console_mail_accepted WHERE id=1').get());

test('somente aceite confirmado marca a instalação, na mesma transação do log e além da retenção', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initConsoleTables(db);
  const log = () => startMailLog(db, 'reset', 'fixture@example.test');
  finishMailLog(db, log(), { status: 'failed', reason: 'connection' });
  finishMailLog(db, log(), { status: 'uncertain', reason: 'unconfirmed' });
  const pending = log();
  initConsoleTables(db);
  assert.equal(hasAcceptance(db), false);
  assert.throws(() => transaction(db, () => {
    finishMailLog(db, pending, { status: 'accepted' });
    assert.equal(hasAcceptance(db), true);
    throw new Error('rollback sintético');
  }), /rollback sintético/);
  assert.equal(hasAcceptance(db), false);

  finishMailLog(db, pending, { status: 'accepted' });
  finishMailLog(db, log(), { status: 'accepted' });
  db.exec('UPDATE console_mail_log SET at=0');
  log();
  assert.equal(db.prepare("SELECT 1 FROM console_mail_log WHERE status='accepted'").get(), undefined);
  initConsoleTables(db);
  assert.equal(hasAcceptance(db), true);
});

test('migração idempotente considera aceite antigo de qualquer tipo de e-mail antes da limpeza', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE console_mail_log (
      id TEXT PRIMARY KEY, kind TEXT, recipient TEXT, status TEXT, reason TEXT,
      at INTEGER, invitation_id TEXT, retry_of TEXT
    );
    INSERT INTO console_mail_log(id,kind,status,at) VALUES ('old','password_changed','accepted',0);
  `);
  initConsoleTables(db);
  startMailLog(db, 'reset', 'fixture@example.test');
  initConsoleTables(db);
  assert.equal(db.prepare("SELECT 1 FROM console_mail_log WHERE id='old'").get(), undefined);
  assert.equal(hasAcceptance(db), true);
});

test('uma conexão já aberta instala o marcador antes de expurgar o primeiro aceite', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE console_invitation_delivery (sent_at INTEGER);
    CREATE TABLE console_mail_log (
      id TEXT PRIMARY KEY, kind TEXT, recipient TEXT, status TEXT, reason TEXT,
      at INTEGER, invitation_id TEXT, retry_of TEXT
    );
    INSERT INTO console_mail_log(id,kind,status,at) VALUES ('before','invite','accepted',0);
  `);
  assert.throws(() => transaction(db, () => {
    startMailLog(db, 'invite', 'rollback@example.test');
    throw new Error('cancelar');
  }), /cancelar/);
  startMailLog(db, 'reset', 'fixture@example.test');
  assert.equal(hasAcceptance(db), true);
  assert.equal(db.prepare("SELECT 1 FROM console_mail_log WHERE id='before'").get(), undefined);
});

test('convite legado comprova aceite só com sent_at, inclusive sem o log correspondente', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE console_invitation_delivery (
      invitation_id TEXT PRIMARY KEY, attempt_id TEXT, attempts INTEGER,
      started_at INTEGER, completed_at INTEGER, sent_at INTEGER
    );
    INSERT INTO console_invitation_delivery VALUES ('legacy','attempt',1,1,2,NULL);
  `);
  initConsoleTables(db);
  assert.equal(hasAcceptance(db), false);
  db.exec('UPDATE console_invitation_delivery SET sent_at=2');
  initConsoleTables(db);
  db.exec('DELETE FROM console_invitation_delivery');
  initConsoleTables(db);
  assert.equal(hasAcceptance(db), true);
});
