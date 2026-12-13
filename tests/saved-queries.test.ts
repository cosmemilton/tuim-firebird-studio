import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { FirebirdConnection } from '../src/lib/firebird-connections';
import { getContext } from '../src/server/auth';
import { removeFirebirdConnection, saveFirebirdConnection } from '../src/server/firebird-connections';
import { catalogAccounts } from './catalog-accounts';
import { deleteSavedQuery, listSavedQueries, openSavedQuery, renameSavedQuery, saveQuery } from '../src/server/saved-queries';
import { initConsoleTables, openStorage } from '../src/server/storage';

const sql = "  SELECT FIRST 10 ID, NOME\r\nFROM CLIENTES WHERE NOME = 'D''Ávila' ORDER BY ID DESC;  ";
const invalid = { code: 'VALIDATION' };

function queries(headers: Headers, { id, revision }: FirebirdConnection) {
  return {
    list: () => listSavedQueries(headers, id, revision),
    open: (key: string) => openSavedQuery(headers, id, revision, key),
    save: (name: string, text = sql) => saveQuery(headers, id, revision, name, text),
    rename: (key: string, name: string) => renameSavedQuery(headers, id, revision, key, name),
    remove: (key: string) => deleteSavedQuery(headers, id, revision, key),
  };
}

async function denied(scope: ReturnType<typeof queries>, key: string, code: string) {
  await assert.rejects(scope.list(), { code });
  await assert.rejects(scope.open(key), { code });
  await assert.rejects(scope.save('Outra consulta'), { code });
  await assert.rejects(scope.rename(key, 'Outro nome'), { code });
  await assert.rejects(scope.remove(key), { code });
}

test('consultas salvas no catálogo local sem credenciais nem execução no Firebird', async t => {
  const directory = mkdtempDisposableSync(join(tmpdir(), 'console-queries-'));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory.path;
  const { db, auth } = await getContext();
  const fork = t.mock.method(childProcess, 'fork', () => assert.fail('Uma consulta salva não deve iniciar um worker.'));
  syncBuiltinESMExports();
  t.after(() => {
    fork.mock.restore();
    syncBuiltinESMExports();
    db.close();
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    directory.remove();
  });

  const password = randomUUID();
  const { admin, activate } = await catalogAccounts(auth, password);
  const alice = await activate('alice');
  const bob = await activate('bob');
  const shared = await saveFirebirdConnection(admin.headers, {
    scope: 'shared', name: 'Comercial', environment: 'Teste', host: 'fb.example.test', port: 3050,
    database: 'COMERCIAL', role: '', charset: 'UTF8', clientKey: 'default', shareUserIds: [alice.userId, bob.userId],
  });
  const personal = await saveFirebirdConnection(alice.headers, {
    scope: 'personal', name: 'Laboratório', environment: 'Teste', host: 'fb.example.test', port: 3050,
    database: 'LABORATORIO', role: '', charset: 'UTF8', clientKey: 'default', shareUserIds: [],
  });
  const mine = queries(alice.headers, shared);
  const other = queries(alice.headers, personal);
  const owner = queries(admin.headers, shared);
  const peer = queries(bob.headers, shared);

  await t.test('migração aditiva preserva os registros e compartilhamentos de uma instalação anterior', async () => {
    // Simula o esquema anterior somente em uma cópia descartável, sem consultas.
    const path = join(directory.path, 'anterior.sqlite');
    await backup(db, path);
    const legacy = new DatabaseSync(path);
    try {
      legacy.exec('DROP TABLE console_saved_query');
      initConsoleTables(legacy);
      assert.equal(legacy.prepare('SELECT count(*) AS n FROM console_saved_query').get()?.n, 0);
      assert.equal(legacy.prepare('SELECT name FROM console_firebird_connection WHERE id=?').get(personal.id)?.name, 'Laboratório');
      assert.equal(legacy.prepare('SELECT count(*) AS n FROM console_firebird_grant WHERE connection_id=?').get(shared.id)?.n, 2);
      assert.deepEqual(legacy.prepare('PRAGMA foreign_key_check').all(), []);
    } finally { legacy.close(); }
  });

  await t.test('aceita apenas o SELECT do editor e rejeita scripts, login, credenciais e nomes inválidos sem salvar', async () => {
    for (const name of ['', '   ', 'nome\ninválido', 'a'.repeat(81), 'token=exemplo']) {
      await assert.rejects(mine.save(name), invalid);
    }
    for (const text of [
      '', '  ', 'SELECT', 'SELECT FIRST 51 * FROM T', sql.padEnd(4097),
      'SELECT * FROM T; SELECT * FROM T', 'SELECT * FROM T; DELETE FROM T',
      'EXECUTE BLOCK AS BEGIN END', 'SET TERM ^ ;', 'SET SQL DIALECT 3',
      "CONNECT 'ALIAS' USER 'USUARIO' PASSWORD 'exemplo'", 'LOGIN USUARIO',
      "SELECT * FROM USUARIOS WHERE SENHA = 'exemplo'", "SELECT ID FROM T WHERE password = 'exemplo'",
      "SELECT ID FROM T WHERE TOKEN = 'exemplo'", "SELECT ID FROM T WHERE \"API_KEY\" = 'exemplo'",
      "SELECT ID FROM T WHERE NOTAS = 'password=exemplo'",
    ]) await assert.rejects(mine.save('Inválida', text), invalid);
    assert.deepEqual(await mine.list(), []);
  });

  await t.test('trocar a conta em outra aba impede salvar na conta ativa mesmo quando ambas acessam o banco', async () => {
    await assert.rejects(saveQuery(bob.headers, shared.id, shared.revision, 'Rascunho', sql, alice.userId), { code: 'FORBIDDEN' });
    assert.deepEqual(await peer.list(), []);
    assert.deepEqual(await mine.list(), []);
    const own = await saveQuery(alice.headers, shared.id, shared.revision, 'Rascunho', sql, alice.userId);
    assert.deepEqual(await mine.list(), [own]);
    await mine.remove(own.id);
  });

  await t.test('nomes únicos por escopo, listagem mínima, renomeação e exclusão preservam as demais consultas', async () => {
    const saved = await mine.save('  Análise  ');
    assert.deepEqual(saved, { id: saved.id, name: 'Análise' });
    await assert.rejects(mine.save(' ANA\u0301LISE '), invalid);
    const another = await mine.save('Resumo', 'SELECT * FROM PEDIDOS');
    await assert.rejects(mine.rename(another.id, 'análise'), invalid);
    await assert.rejects(mine.rename(another.id, ' '), invalid);
    await assert.rejects(mine.rename(another.id, 'senha=exemplo'), invalid);
    const renamed = await mine.rename(saved.id, '  Vendas  ');
    assert.deepEqual(renamed, { id: saved.id, name: 'Vendas' });
    assert.deepEqual(await mine.list(), [{ id: another.id, name: 'Resumo' }, { id: saved.id, name: 'Vendas' }]);
    assert.deepEqual(await mine.open(saved.id), { ...renamed, sql });
    assert.equal(await mine.remove(another.id), null);
    await assert.rejects(mine.open(another.id), invalid);
    await assert.rejects(mine.remove(another.id), invalid);
    assert.deepEqual(await mine.list(), [renamed]);
  });

  const [saved] = await mine.list();
  await t.test('SQL cifrado sobrevive à reabertura e a uma nova inicialização da mesma instalação', async () => {
    const reopened = openStorage();
    try {
      initConsoleTables(reopened.db);
      const row = reopened.db.prepare('SELECT * FROM console_saved_query WHERE id=?').get(saved.id);
      assert.ok(row?.sql_ciphertext);
      assert.equal(JSON.stringify(row).includes('CLIENTES'), false);
      assert.equal(reopened.db.prepare('SELECT count(*) AS n FROM console_firebird_credential').get()?.n, 0);
    } finally { reopened.db.close(); }
    assert.deepEqual(await mine.open(saved.id), { ...saved, sql });
  });

  await t.test('mesmo nome em dois bancos e três usuários, inclusive o Administrator, sem acesso cruzado por ID', async () => {
    for (const scope of [owner, peer, other]) {
      assert.deepEqual(await scope.list(), []);
      const theirs = await scope.save(saved.name, 'SELECT * FROM PEDIDOS');
      assert.notEqual(theirs.id, saved.id);
      await assert.rejects(scope.open(saved.id), invalid);
      await assert.rejects(scope.rename(saved.id, 'Invasão'), invalid);
      await assert.rejects(scope.remove(saved.id), invalid);
      await assert.rejects(mine.open(theirs.id), invalid);
      assert.deepEqual(await scope.list(), [theirs]);
      assert.equal((await scope.open(theirs.id)).sql, 'SELECT * FROM PEDIDOS');
    }
    assert.deepEqual(await mine.open(saved.id), { ...saved, sql });
    await denied(queries(admin.headers, personal), (await other.list())[0].id, 'NOT_FOUND');
    await denied(queries(new Headers(), shared), saved.id, 'UNAUTHENTICATED');
  });

  await t.test('copiar o conteúdo cifrado para outro registro não permite ler a consulta original', async () => {
    const copy = await owner.save('Cópia', 'SELECT ID FROM PEDIDOS');
    db.prepare('UPDATE console_saved_query SET sql_ciphertext=(SELECT sql_ciphertext FROM console_saved_query WHERE id=?) WHERE id=?')
      .run(saved.id, copy.id);
    await assert.rejects(owner.open(copy.id), invalid);
    assert.deepEqual(await mine.open(saved.id), { ...saved, sql });
    await owner.remove(copy.id);
  });

  await t.test('limite de 100 por usuário e conexão permite salvar novamente após liberar uma vaga', async () => {
    for (let n = 2; n <= 100; n++) await owner.save('Consulta ' + n);
    const all = await owner.list();
    assert.equal(all.length, 100);
    await assert.rejects(owner.save('Excedente'), invalid);
    const independent = await mine.save('a'.repeat(80), sql.padEnd(4096));
    assert.equal((await mine.open(independent.id)).sql, sql.padEnd(4096));
    await owner.remove(all[0].id);
    await owner.save('Reposição');
    assert.equal((await owner.list()).length, 100);
  });

  await t.test('revisão antiga e revogação bloqueiam todas as operações até a autorização atual', async () => {
    const updated = await saveFirebirdConnection(admin.headers, { ...shared, name: 'Comercial atualizado' });
    await denied(mine, saved.id, 'CONFLICT');
    assert.deepEqual(await queries(alice.headers, updated).open(saved.id), { ...saved, sql });
    const revoked = await saveFirebirdConnection(admin.headers, { ...updated, shareUserIds: [bob.userId] });
    await denied(queries(alice.headers, revoked), saved.id, 'NOT_FOUND');
    assert.equal((await queries(bob.headers, revoked).list()).length, 1);
    const restored = await saveFirebirdConnection(admin.headers, { ...revoked, shareUserIds: shared.shareUserIds });
    assert.deepEqual(await queries(alice.headers, restored).open(saved.id), { ...saved, sql });
    await removeFirebirdConnection(admin.headers, restored.id, restored.revision);
    assert.equal(db.prepare('SELECT count(*) AS n FROM console_saved_query WHERE connection_id=?').get(shared.id)?.n, 0);
    assert.equal((await other.list()).length, 1);
  });

  await t.test('política obrigatória de MFA também protege consultas já salvas', async () => {
    const [query] = await other.list();
    db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
    await denied(other, query.id, 'MFA_REQUIRED');
  });
  assert.equal(fork.mock.callCount(), 0);
});
