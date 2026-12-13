import assert from 'node:assert/strict';
import { require as tsRequire } from 'tsx/cjs/api';

const { runFirebirdWorker } = tsRequire('../../src/server/firebird-probe.ts', import.meta.url);
const { validatedChange } = tsRequire('../../src/server/firebird-mutation.ts', import.meta.url);

export async function checkNativeMutation(options) {
  assert.equal(options.host, '127.0.0.1');
  assert.equal(options.database, 'console_lab');
  const name = 'TESTE_EDICAO';
  const read = (mode = 'rows', table = name, kind = 'table') =>
    runFirebirdWorker(options, { mode, object: { kind, name: table } });
  function change(data, table = name, authorize = () => {}) {
    return runFirebirdWorker(options, { mode: 'mutation', table, change: validatedChange(table, data, table) }, authorize);
  }
  const ok = async (data, table, affected = 1) => {
    assert.deepEqual(await change(data, table), { affected });
  };
  const row = { ID: '1', NOME: "São João d'Água" };
  const original = { ...row, NOME: 'Lâmpada' };
  const detail = await read('object');
  assert.equal(detail.tableFields[0].primary, true);
  assert.equal(detail.tableFields[1].editable, true);
  assert.deepEqual((await read()).rows, []);
  let checked = false;
  await assert.rejects(change({ op:'insert', values: row }, name, () => {
    checked = true;
    throw new Error('Simulated access revocation');
  }), { code: 'FORBIDDEN' });
  assert.ok(checked);
  assert.deepEqual((await read()).rows, []);
  await ok({ op:'insert', values: row });
  const data = await read();
  assert.deepEqual(data.rows, [Object.values(row)]);
  assert.deepEqual(data.rowEditable, [true]);
  await ok({ op:'update', original:row, values:{ NOME:original.NOME } });
  await assert.rejects(change({ op:'delete', original:row }), { code:'STALE_ROW' });
  await assert.rejects(change({ op:'update', original, values:{ ID:'2' } }), { code:'VALIDATION' });
  assert.deepEqual((await read()).rows, [Object.values(original)]);
  await ok({ op:'delete', original });
  assert.deepEqual((await read()).rows, []);
  await assert.rejects(change({ op:'insert', values:row }, 'CLIENTES'), { code:'FIREBIRD_DENIED' });
  console.log('Inserção, alteração, remoção, conflito, negação de acesso e rollback validados.');

  await ok({ op:'addColumn', name:'EXTRA', type:'VARCHAR', length:15 });
  await ok({ op:'resizeColumn', name:'EXTRA', length:40 });
  await assert.rejects(change({ op:'resizeColumn', name:'EXTRA', length:20 }), { code:'VALIDATION' });
  await ok({ op:'renameColumn', name:'EXTRA', to:'COMPLEMENTO' });
  assert.equal((await read('object')).tableFields[2].name, 'COMPLEMENTO');
  await ok({ op:'dropColumn', name:'COMPLEMENTO' });
  await ok({ op:'insert', values:row });
  await ok({ op:'insert', values:{ID:'2'} });
  await ok({ op:'clear' }, name, 2);
  assert.deepEqual((await read()).rows, []);
  await ok({ op:'dropTable' });
  await assert.rejects(read('object'), { code:'CONNECTION_FAILED' });
  console.log('Criação, ampliação, renomeação, remoção de coluna, limpeza e exclusão da tabela validadas.');

  const composite = 'TESTE_COMPOSTA';
  const key = { COD:'9007199254740993', ITEM:'1' };
  const withDecimals = { ...key, TEXTO:'Teste', VALOR:'41.02' };
  const asObject = data => Object.fromEntries(data.columns.map((column, index) => [column, data.rows[0][index]]));
  const fields = (await read('object', composite)).tableFields;
  assert.deepEqual(fields.filter(f => f.primary).map(f => f.name), ['COD','ITEM']);
  assert.ok(fields.at(-1).computed && !fields.at(-1).editable);
  await ok({ op:'insert', values:withDecimals }, composite);
  const exact = asObject(await read('rows',composite));
  assert.equal(exact.COD,key.COD);
  assert.equal(exact.VALOR,'41.02');
  assert.equal(exact.TOTAL,'82.04');
  await assert.rejects(change({ op:'update', original:exact, values:{ TOTAL:'44' } }, composite), { code:'VALIDATION' });
  await assert.rejects(change({ op:'delete', original:key }, composite), { code:'VALIDATION' });
  await ok({ op:'update', original:exact, values:{ TEXTO:'x'.repeat(513), VALOR:null } }, composite);
  const long = await read('rows',composite);
  assert.deepEqual(long.rowEditable,[false]);
  await assert.rejects(change({ op:'delete', original:asObject(long) }, composite), { code:'VALIDATION' });
  const defaults = 'TESTE_DEFAULTS';
  await ok({ op:'insert', values:{} }, defaults);
  assert.equal((await read('rows', defaults)).rows[0][1],'9');
  assert.equal((await read('rows', defaults)).rowEditable[0],false);
  assert.ok((await read('object', defaults)).tableFields[0].identity);
  console.log('PK composta exata, DECIMAL, valor nulo, defaults, identidade, coluna calculada e proteção de linhas truncadas validados.');

  await assert.rejects(change({ op:'index', name:'PK_COMPOSTA', active:false }, composite), { code:'VALIDATION' });
  await ok({ op:'indexes', active:false }, composite, 2);
  await ok({ op:'indexes', active:false }, composite, 0);
  await ok({ op:'index', name:'IDX_MUT', active:true }, composite);
  await ok({ op:'indexes', active:true }, composite);
  await ok({ op:'triggers', active:false }, composite, 2);
  await ok({ op:'triggers', active:false }, composite, 0);
  await ok({ op:'trigger', name:'TR_MUT', active:true }, composite);
  await ok({ op:'triggers', active:true }, composite);
  await ok({ op:'createView', name:'V_MUT', columns:['COD','ITEM'] }, composite);
  await ok({ op:'createProcedure', name:'P_MUT', columns:['COD','ITEM'] }, composite);
  assert.deepEqual((await read('rows','V_MUT','view')).rows, [[key.COD,key.ITEM]]);
  const proc = await read('object','P_MUT','procedure');
  assert.equal(proc.sections[0].grid.rows.length,2);
  console.log('Alteração individual e em lote de índices e triggers, proteção da PK, view e procedure validadas.');
}
