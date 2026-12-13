import assert from 'node:assert/strict';
import test from 'node:test';
import type { FirebirdExportTarget, FirebirdGrid, FirebirdObjectRef, FirebirdRowOptions } from '../src/lib/firebird-catalog';

type Query = (sql: string, params: unknown[], limit: number) => Promise<{ rows: unknown[][]; truncated: boolean }>;
const { readExportTarget, sampleRows } = require('../scripts/firebird-catalog.cjs') as {
  readExportTarget: (query: Query, name: string) => Promise<FirebirdExportTarget>;
  sampleRows: (query: Query, object: FirebirdObjectRef, options: FirebirdRowOptions) => Promise<FirebirdGrid>;
};

const table = 'Itens "A"';
const columns = [
  ['ITEM ', 8, 0, 0, 0, 4, null, 1, 'RDB$1', 'DEFINICAO_PRIVADA', null, null, null, 0, 0, 1, null],
  ['CODIGO ', 37, 0, 0, 0, 15, 'UTF8 ', 0, 'RDB$2', null, null, null, null, 0, 0, 0, 'UTF8 '],
];

function fixture({ dialect = 3, present = true, truncated = false } = {}): Query {
  return async (sql, params, limit) => {
    assert.match(sql, /^SELECT /);
    assert.doesNotMatch(sql, /Itens/);
    if (sql.includes('MON$SQL_DIALECT')) return { rows:[[dialect]], truncated:false };
    assert.deepEqual(params, [table]);
    if (sql.includes('FROM RDB$RELATIONS ')) {
      assert.match(sql, /RDB\$VIEW_BLR IS NULL/);
      assert.equal(limit, 1);
      return { rows:present ? [[table]] : [], truncated:false };
    }
    assert.equal(limit, 4096);
    if (sql.includes('FROM RDB$RELATION_FIELDS ')) return { rows:columns, truncated:false };
    assert.match(sql, /CONSTRAINT_TYPE='UNIQUE'/);
    assert.match(sql, /INDEX_INACTIVE/);
    return { rows:[['U', 2, 0, 'ITEM '], ['U', 2, 1, 'CODIGO '], ['PARCIAL', 2, 0, 'CODIGO ']], truncated };
  };
}

test('destino aceita só tabela confirmada, campos de exportação e chaves únicas completas', async () => {
  const result = await readExportTarget(fixture(), table);
  assert.equal(result.name, table);
  assert.deepEqual(result.fields.map(f => [f.name,f.primary,f.type,f.collation]),
    [['ITEM',true,'INTEGER',null], ['CODIGO',false,'VARCHAR(15)','UTF8']]);
  assert.deepEqual(result.uniqueKeys, [['ITEM','CODIGO']]);
  assert.doesNotMatch(JSON.stringify(result), /DEFINICAO_PRIVADA|RDB\$/);
  assert.deepEqual((await readExportTarget(fixture({truncated:true}),table)).uniqueKeys, []);
  await assert.rejects(readExportTarget(fixture({present:false}), table), {workerCode:17});
  await assert.rejects(readExportTarget(fixture({dialect:1}), table), {workerCode:30});
});

test('amostra fornece os tipos na ordem da projeção e mantém o limite da consulta sem ler outra tabela', async () => {
  const read: Query = async (sql, params, limit) => {
    if (sql.includes('FROM RDB$RELATION_FIELDS ')) return fixture()(sql,params,limit);
    assert.match(sql, /^SELECT FIRST 2 /);
    assert.match(sql, /FROM "Itens ""A"""$/);
    assert.equal(limit, 1);
    return { rows:[['001','1234']], truncated:true };
  };
  const result = await sampleRows(read, {kind:'table',name:table}, {columns:['CODIGO','ITEM'],first:1});
  assert.deepEqual(result.rows, [['001','1234']]);
  assert.deepEqual(result.sourceFields?.map(field => field.type), ['VARCHAR(15)','INTEGER']);
  assert.equal(result.limit,1);
  assert.equal(result.truncated,true);
});
