import assert from 'node:assert/strict';
import test from 'node:test';
import type { FirebirdDiagnostics } from '../src/lib/firebird-catalog';

const { diagnose } = require('../scripts/firebird-catalog-diagnostics.cjs') as {
  diagnose: (args: object) => Promise<{ diagnostics: FirebirdDiagnostics; rows?: unknown[][] }>;
};
type Sample = { rows: unknown[][]; truncated?: boolean };
const { limitCatalogResult } = require('../scripts/firebird-catalog.cjs') as {
  limitCatalogResult: (result: object) => { rows: string[][]; diagnostics?: FirebirdDiagnostics };
};
const initial = { rows: [[7n, null, null, null]] };
const sample = { rows: [[7n, 'CLIENTES  ', 3n, 0n]] };
function fixture(samples: Sample[] = [initial, sample]) {
  const calls: string[] = [];
  const args = {
    mode: 'execute', limit: 2, indirect: false,
    attachment: {
      client: { statusAction: (fn: (status: object) => unknown) => fn({}) },
      async startTransaction(options: object) {
        calls.push('start');
        assert.deepEqual(options, {accessMode:'READ_ONLY', isolation:'SNAPSHOT', waitMode:'NO_WAIT'});
        return { async rollback() { calls.push('rollback'); } };
      },
    },
    statement: { statementHandle: {
      async getPlanAsync(_: object, detailed: boolean) {
        calls.push(detailed ? 'detailed' : 'classic');
        if (detailed) throw new Error('unsupported');
        return 'PLAN (CLIENTES NATURAL)';
      },
    } },
    readQuery: () => async (sql: string, params: unknown[], limit: number) => {
      assert.match(sql, /MON\$ATTACHMENT_ID=CURRENT_CONNECTION/);
      assert.match(sql, /MON\$TRANSACTION_ID<>CURRENT_TRANSACTION/);
      assert.match(sql, /MON\$STAT_GROUP=2/);
      assert.deepEqual(params, []);
      assert.equal(limit, 1024);
      const next = samples.shift();
      if (!next) throw new Error('MON$ unavailable');
      return next;
    },
    async execute() { calls.push('execute'); return { rows: [[1],[2]], truncated:true }; },
  };
  return { calls, args };
}

test('preparo isolado aceita apenas o plano clássico e nunca executa nem mede', async () => {
  const { calls, args } = fixture();
  const result = await diagnose({...args, mode:'prepare'});
  assert.deepEqual(calls, ['detailed','classic']);
  assert.deepEqual(result, { diagnostics: {plan:{detailed:null, classic:'PLAN (CLIENTES NATURAL)'}, performance:null} });
  assert.deepEqual(await diagnose({...args, mode:'prepare', indirect:true}), { diagnostics:{plan:null,performance:null} });
  assert.deepEqual(calls, ['detailed','classic']);
});

test('execução única mede a diferença em duas transações mesmo sem suporte a planos', async () => {
  const { calls, args } = fixture([{rows:[[7n,'A',50n,90n]]}, {rows:[[7n,'A',50n,91n], ...sample.rows]}]);
  const { diagnostics, rows } = await diagnose({...args, statement:{}});
  assert.deepEqual(calls, ['start','rollback','execute','start','rollback']);
  assert.deepEqual(rows, [[1],[2]]);
  assert.equal(diagnostics.plan, null);
  const p = diagnostics.performance;
  assert.ok(p && p.durationMs >= 0 && p.truncated);
  assert.equal(p.rows, 2);
  assert.equal(p.limit, 2);
  assert.deepEqual(p.reads, [
    {table:'CLIENTES',sequential:3,indexed:0}, {table:'A',sequential:0,indexed:1},
  ]);
});

test('medições ausentes, ambíguas ou de outra conexão não viram zeros nem invalidam a grade', async () => {
  for (const samples of [
    [], [initial], [initial, initial], [sample, sample], [sample, initial],
    [initial, { ...sample, truncated:true }], [initial, {rows:[]}],
    [initial, {rows:[...sample.rows, ...sample.rows]}],
    [sample, {rows:[[7,'CLIENTES',2,1]]}], [initial, {rows:[[8,'CLIENTES',2,1]]}],
    [initial, {rows:[[7,'A',1,0],[8,'B',1,0]]}],
    ...[null, -1n, 2n ** 55n, '2', 0.5].map(value => [initial, { rows:[[7,'A',value,1]] }]),
  ]) {
    const { calls, args } = fixture(samples);
    const { diagnostics, rows } = await diagnose({...args, indirect:true});
    assert.equal(diagnostics.plan, null);
    assert.deepEqual(rows, [[1],[2]]);
    assert.equal(diagnostics.performance?.reads, null);
    assert.equal(calls.filter(c => c === 'execute').length, 1);
    assert.equal(calls.filter(c => c === 'rollback').length, calls.filter(c => c === 'start').length);
  }
});

test('falha na consulta é propagada sem segunda execução nem resultado antigo', async () => {
  const { calls, args } = fixture();
  await assert.rejects(diagnose({...args, execute: async () => {
    calls.push('execute');
    throw new Error('fetch failed');
  }}), /fetch failed/);
  assert.deepEqual(calls, ['detailed','classic','start','rollback','execute']);
});

test('o diagnóstico cede espaço à grade sem ultrapassar o limite de transporte', () => {
  const rows = [['x'.repeat(2 * 1024 * 1024 - 16)]];
  const result = limitCatalogResult({ rows, diagnostics:{plan:{classic:'PLAN (A NATURAL)'}, performance:{rows:1}} });
  assert.equal(result.rows, rows);
  assert.equal(result.diagnostics, undefined);
  assert.throws(() => limitCatalogResult({rows, truncated:false}), {workerCode:19});
});
