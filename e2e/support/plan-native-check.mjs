import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

// Called only by the disposable Firebird 3 fixture. No credentials or SQL in the log.
export async function checkNativePlan(options, secondDatabase) {
  assert.equal(options.host, '127.0.0.1');
  assert.notEqual(options.username.toUpperCase(), 'SYSDBA');
  async function read(name, selection, diagnostics, expected = 0, database = options.database) {
    const object = { name, kind:name.startsWith('V_') || name === 'Visão' ? 'view' : 'table' };
    const child = fork(path.resolve('scripts/firebird-probe.cjs'), { execArgv:[], silent:true, windowsHide:true });
    const done = once(child, 'exit');
    let data;
    child.once('message', value => { data = value; });
    const deadline = setTimeout(() => child.kill(), 25000);
    try {
      child.send({ ...options, database, request:{ mode:'rows', object, selection, diagnostics } });
      const [code] = await done;
      assert.equal(code, expected, name + ' · ' + diagnostics);
      if (expected) assert.equal(data, undefined);
      return data;
    } finally { clearTimeout(deadline); }
  }
  const planOnly = await read('V_FALHA', {}, 'prepare');
  assert.deepEqual(Object.keys(planOnly).sort(), ['performance','plan']);
  assert.equal(planOnly.performance, null);
  assert.ok(planOnly.plan.detailed);
  await read('V_FALHA', {}, 'execute', 18);
  await read('SEM_ACESSO', {}, 'prepare', 16);
  console.log('Preparo sem execução. A mesma view falha ao buscar linhas. Tabela sem permissão recusada.');
  const [scan, lookup] = await Promise.all([
    read('TESTE_EXPORTACAO', {first:2}, 'execute'),
    read('CLIENTES', {where:{column:'ID',value:'1'}}, 'execute'),
  ]);
  const a = scan.diagnostics, b = lookup.diagnostics;
  assert.match(a.plan.detailed, /Full Scan/i);
  assert.match(a.plan.classic, /NATURAL/i);
  assert.match(b.plan.detailed, /Index .*Scan/i);
  assert.match(b.plan.classic, /INDEX/i);
  assert.equal(scan.rows.length, 2);
  assert.equal(a.performance.truncated, true);
  assert.equal(a.performance.rows, scan.rows.length);
  assert.ok(Number.isFinite(a.performance.durationMs) && a.performance.durationMs >= 0);
  assert.deepEqual(a.performance.reads, [{table:'TESTE_EXPORTACAO',sequential:3,indexed:0}]);
  assert.deepEqual(b.performance.reads, [{table:'CLIENTES',sequential:0,indexed:1}]);
  console.log('Simultâneas. Varredura 3 leituras, 2 linhas e amostra limitada. Índice 1 leitura e 1 linha.');
  const [sorted, joined] = await Promise.all([
    read('TESTE_EXPORTACAO', {first:1,order:{column:'ROTULO',descending:false}}, 'execute'),
    read('V_ITENS', {}, 'execute', 0, secondDatabase),
  ]);
  assert.match(sorted.diagnostics.plan.detailed, /Sort/);
  assert.deepEqual(sorted.diagnostics.performance.reads, [{table:'TESTE_EXPORTACAO',sequential:53,indexed:0}]);
  assert.match(joined.diagnostics.plan.detailed, /Join/i);
  assert.deepEqual(joined.diagnostics.performance.reads.map(row => row.table).sort(), ['CLIENTES','PEDIDOS']);
  console.log('Ordenação 53 leituras, 1 linha retornada. Junção da view em outro banco, 2 tabelas medidas.');
  const normal = await read('CLIENTES', {}, undefined);
  assert.equal(normal.diagnostics, undefined);
  const missing = await read('CLIENTES', {where:{column:'ID',value:'999'}}, 'execute');
  assert.equal(missing.rows.length, 0);
  assert.equal(missing.diagnostics.performance.reads, null);
  console.log('Grade comum sem diagnóstico. Busca sem linhas e sem contadores atribuíveis tratada como indisponível.');
  const indirect = await read('Visão', {}, 'prepare');
  assert.deepEqual(indirect, {plan:null, performance:null});
  const unicode = await read('Visão', {}, 'execute');
  assert.equal(unicode.diagnostics.plan, null);
  assert.equal(unicode.diagnostics.performance.rows, 1);
  assert.deepEqual(unicode.rows, [['1']]);
  console.log('Identificador acentuado. Grade preservada sem exibir plano do bloco auxiliar.');
}
