import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';

const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment') as {
  AttachmentImpl: { prototype: {
    startTransaction: (options: object) => Promise<unknown>;
    prepare: (tx: object, sql: string) => Promise<unknown>;
  } };
};
const { exportRows } = require('../scripts/firebird-catalog-export-stream.cjs') as {
  exportRows: (client: object, handle: object, options: object, write: (text: string) => Promise<void>,
    ready: () => Promise<void>, checking: () => void) => Promise<void>;
};

// Replace only the native boundary. The real catalog queries, field mapping,
// projection, fetch loop, serialization and progress callbacks all run.
type Column = [name: string, code: number, identity?: number, calculated?: boolean];
type Table = { columns: Column[]; rows: unknown[][] };
type Options = { first?: number; commitEvery?: number; charset?: string; denied?: string; cancelWrite?: boolean };
function fixture(t: TestContext, tables: Record<string, Table>, options: Options = {}) {
  const events: string[] = [];
  const prepared: string[] = [];
  const written: string[] = [];
  const client = { statusAction: (action: (status: object) => unknown) => action({}) };
  const tx = { async rollback() { events.push('rollback'); } };
  t.mock.method(AttachmentImpl.prototype, 'startTransaction', async (settings: object) => {
    assert.deepEqual(settings, { accessMode: 'READ_ONLY', isolation: 'SNAPSHOT', waitMode: 'NO_WAIT' });
    return tx;
  });
  t.mock.method(AttachmentImpl.prototype, 'prepare', async (transaction: object, sql: string) => {
    assert.equal(transaction, tx);
    const name = Object.keys(tables).find(key => sql.endsWith(' FROM "' + key.replaceAll('"', '""') + '"'));
    if (name) {
      prepared.push(sql);
      if (name === options.denied) throw new Error('permission denied');
    }
    return {
      async dispose() { if (name) events.push('dispose ' + name); },
      async executeQuery(_: unknown, params: string[]) {
        let rows: unknown[][];
        if (name) {
          events.push('execute ' + name);
          rows = tables[name].rows;
        } else if (sql.includes('MON$SQL_DIALECT')) rows = [[3]];
        else if (sql.startsWith('SELECT RDB$RELATION_NAME ')) rows = [[params[0]]];
        else {
          assert.match(sql, /^SELECT r\.RDB\$FIELD_NAME,/);
          rows = tables[params[0]].columns.map(([field, code, identity, calculated]) =>
            [field, code, 0, null, 0, 40, 'UTF8', 0, null, null, null, null, identity, Number(!!calculated)]);
        }
        let offset = 0;
        return {
          async fetch({ fetchSize }: { fetchSize: number }) {
            if (name) events.push('fetch ' + fetchSize);
            const batch = rows.slice(offset, offset + fetchSize);
            offset += batch.length;
            return batch;
          },
          async close() { if (name) events.push('close ' + name); },
        };
      },
    };
  });
  const run = () => exportRows(client, {}, { charset: 'UTF8', tables: Object.keys(tables), ...options },
    async text => {
      if (options.cancelWrite && text.startsWith('INSERT')) throw Object.assign(new Error('cancel'), { workerCode: 15 });
      written.push(text);
    },
    async () => { events.push('ready'); },
    () => { events.push('checking'); });
  return { run, events, prepared, written };
}

test('exportação valida todas as projeções antes de escrever e preserva o SQL e os lotes entre tabelas', async t => {
  const { run, prepared, written, events } = fixture(t, {
    ITENS: {
      columns: [['C"OD', 16, 1], ['NOME', 37], ['CALC', 7, undefined, true]],
      rows: [['9223372036854775807', "D'Ávila"], ['2', null], ['3', 'fora do limite']],
    },
    'T"B': { columns: [['ID', 7, 0]], rows: [[1]] },
  }, { first: 2, commitEvery: 3 });
  await run();
  const select = 'SELECT TRIM(CAST("C""OD" AS VARCHAR(128) CHARACTER SET UTF8)), "NOME" FROM "ITENS"';
  const fallback = 'SELECT 1 FROM "T""B"';
  assert.deepEqual(prepared, [select, fallback, select, fallback]);
  assert.deepEqual(events, [
    'checking', 'dispose ITENS', 'checking', 'dispose T"B', 'ready',
    'execute ITENS', 'fetch 2', 'fetch 1', 'close ITENS', 'dispose ITENS',
    'execute T"B', 'fetch 2', 'fetch 1', 'close T"B', 'dispose T"B', 'rollback',
  ]);
  assert.deepEqual(written, [
    '\n-- Dados: ITENS\n',
    '-- Identidade BY DEFAULT preservada; ajuste a sequencia no destino.\n',
    `INSERT INTO "ITENS" ("C""OD", "NOME") VALUES (9223372036854775807, 'D''Ávila');\n`,
    'INSERT INTO "ITENS" ("C""OD", "NOME") VALUES (2, NULL);\n',
    '-- Limite aplicado: ha mais registros nesta tabela.\n',
    '-- 2 registro(s) desta tabela.\n',
    '\n-- Dados: T"B\n',
    '-- Identidade GENERATED ALWAYS omitida; revise os relacionamentos e os triggers.\n',
    'INSERT INTO "T""B" DEFAULT VALUES;\n',
    'COMMIT WORK;\n',
    '-- 1 registro(s) desta tabela.\n',
  ]);
});

test('exportação sem limite lê blocos de 32, sem duplicar linhas, e fecha o lote parcial', async t => {
  const rows = Array.from({ length: 33 }, (_, i) => [String(i)]);
  const { run, events, written } = fixture(t, { T: { columns: [['N', 8]], rows } }, { commitEvery: 20 });
  await run();
  assert.deepEqual(events.filter(e => e.startsWith('fetch')), ['fetch 32', 'fetch 32', 'fetch 32']);
  assert.deepEqual(written.filter(s => s.startsWith('INSERT')), rows.map(([n]) => 'INSERT INTO "T" ("N") VALUES (' + n + ');\n'));
  assert.equal(written.filter(s => s === 'COMMIT WORK;\n').length, 2);
  assert.equal(written.at(-1), 'COMMIT WORK;\n');
});

test('tabela sem permissão impede iniciar a resposta, mesmo quando outra tabela foi validada', async t => {
  const table: Table = { columns: [['N', 8]], rows: [['1']] };
  const { run, events, written } = fixture(t, { T: table, OUTRA: table }, { denied: 'OUTRA' });
  await assert.rejects(run(), { workerCode: 16 });
  assert.deepEqual(events, ['checking', 'dispose T', 'checking', 'rollback']);
  assert.deepEqual(written, []);
});

test('campo não ASCII em conexão sem UTF8 interrompe a pré-validação antes de preparar dados', async t => {
  const { run, events, prepared } = fixture(t, { T: { columns: [['CÓDIGO', 8]], rows: [] } }, { charset: 'WIN1252' });
  await assert.rejects(run(), { workerCode: 27 });
  assert.deepEqual(events, ['checking', 'rollback']);
  assert.deepEqual(prepared, []);
});

test('tabelas vazias e tabelas no limite exato não recebem um aviso falso de truncamento', async t => {
  const { run, events, written } = fixture(t, {
    VAZIA: { columns: [['N', 8]], rows: [] },
    UMA: { columns: [['N', 8]], rows: [['1']] },
  }, { first: 1 });
  await run();
  assert.deepEqual(events.filter(e => e.startsWith('fetch')), ['fetch 1', 'fetch 1', 'fetch 1']);
  assert.deepEqual(written, [
    '\n-- Dados: VAZIA\n', '-- 0 registro(s) desta tabela.\n',
    '\n-- Dados: UMA\n', 'INSERT INTO "UMA" ("N") VALUES (1);\n', '-- 1 registro(s) desta tabela.\n',
  ]);
});

test('tipo sem literal só pode gerar NULL e usa indicador de presença no SELECT', async t => {
  const { run, prepared, written } = fixture(t, { T: { columns: [['N', 900]], rows: [[null], [1]] } });
  await assert.rejects(run(), { workerCode: 33 });
  const projection = 'SELECT CASE WHEN "N" IS NULL THEN CAST(NULL AS SMALLINT) ELSE 1 END FROM "T"';
  assert.deepEqual(prepared, [projection, projection]);
  assert.deepEqual(written, ['\n-- Dados: T\n', 'INSERT INTO "T" ("N") VALUES (NULL);\n']);
});

test('falhas de valor, tamanho e cancelamento encerram cursor, instrução e transação', async t => {
  for (const [value, type, workerCode] of [['inválido', 7, 33], ['a'.repeat(1024 * 1024), 37, 33], ['1', 8, 15]] as const) {
    await t.test('tipo ' + type, async child => {
      const { run, events, written } = fixture(child, { T: { columns: [['N', type]], rows: [[value]] } },
        { cancelWrite: workerCode === 15 });
      await assert.rejects(run(), { workerCode });
      assert.deepEqual(events.slice(-3), ['close T', 'dispose T', 'rollback']);
      assert.deepEqual(written, ['\n-- Dados: T\n']);
    });
  }
});
