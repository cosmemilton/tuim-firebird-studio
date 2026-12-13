import assert from 'node:assert/strict';
import test from 'node:test';
import { firebirdCategories, type FirebirdMetadataSearch } from '../src/lib/firebird-catalog';
import { normalizeSearchTerm } from '../src/server/firebird-catalog';

type Query = (sql: string, params: string[], limit: number) =>
  Promise<{ rows: [number, string, string | null][]; truncated: boolean }>;
const { searchMetadata } = require('../scripts/firebird-catalog.cjs') as {
  searchMetadata: (query: Query, term: string) => Promise<FirebirdMetadataSearch>;
};

test('a pesquisa normaliza apenas as pontas e aceita até 63 caracteres', () => {
  assert.equal(normalizeSearchTerm(" \tRótulo  d'água_% \n"), "Rótulo  d'água_%");
  assert.equal(normalizeSearchTerm(' Á'.trim().repeat(63)), 'Á'.repeat(63));
  for (const invalid of [null, 5, '', '  \n', 'X'.repeat(64), 'A\0B', '\ud800']) {
    assert.throws(() => normalizeSearchTerm(invalid), { code:'VALIDATION' });
  }
});

test('o worker pesquisa apenas nomes do catálogo em uma consulta parametrizada e mantém a indicação de limite', async () => {
  const kinds = Object.keys(firebirdCategories);
  const term = "Cli%_  d'Água";
  let calls = 0;
  const results = await searchMetadata(async (sql, params, limit) => {
    calls++;
    assert.equal(limit, 50);
    assert.match(sql, /^SELECT FIRST 51\b/);
    assert.match(sql, /CONTAINING/);
    assert.ok(!sql.includes(term));
    assert.deepEqual(params, [term]);
    assert.equal(sql.match(/\?/g)?.length, 1);
    assert.equal(sql.match(/UNION ALL/g)?.length, kinds.length);
    assert.match(sql, /RDB\$RELATION_FIELDS/);
    assert.match(sql, /RDB\$PACKAGE_NAME IS NULL/);
    assert.match(sql, /RDB\$SYSTEM_FLAG/);
    assert.doesNotMatch(sql, /RDB\$(?:PROCEDURE_SOURCE|TRIGGER_SOURCE|DESCRIPTION)|EXECUTE|LIKE/i);
    return {
      rows: [[kinds.indexOf('table'), 'CLIENTES   ', null], [kinds.indexOf('view'), 'V_CLIENTES  ', 'NOME  ']],
      truncated: true,
    };
  }, '  ' + term + ' ');
  assert.equal(calls, 1);
  assert.deepEqual(results, { hits:[
    { kind:'table', name:'CLIENTES', column:null }, { kind:'view', name:'V_CLIENTES', column:'NOME' },
  ], truncated:true });
});

test('o worker evita executar consultas vazias, inválidas ou acima do limite', async () => {
  for (const term of ['  ', '\0', 'a'.repeat(64)]) {
    await assert.rejects(searchMetadata(async () => assert.fail('Consulta indevida'), term), { workerCode:19 });
  }
});
