import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';

// Only used by the private, loopback-only Firebird fixture.
export async function checkNativeCatalog(options, secondDatabase) {
  assert.equal(options.host, '127.0.0.1');
  async function read(request, override = {}, expectedCode = 0) {
    const worker = fork(path.resolve('scripts/firebird-probe.cjs'), { execArgv: [], silent: true, windowsHide: true });
    const exit = once(worker, 'exit');
    const deadline = setTimeout(() => worker.kill(), 25_000);
    let result;
    worker.once('message', value => { result = value; });
    worker.send({ ...options, ...override, request });
    try {
      const [code] = await exit;
      assert.equal(code, expectedCode, request.mode + ' ' + (request.object?.kind ?? 'database'));
      return result;
    } finally {
      clearTimeout(deadline);
    }
  }
  const objects = {
    table: 'CLIENTES', view: 'V_CLIENTES', procedure: 'P_CONSULTA', function: 'F_SOMA', trigger: 'TR_CLIENTE',
    domain: 'D_NOME', sequence: 'SEQ_CLIENTE', role: 'CONSULTA', exception: 'E_CADASTRO', index: 'IDX_CLIENTES_NOME',
  };
  function expectLink(detail, direction, type, name, kind, field) {
    const section = detail.sections.find(s => s.key === 'dependencies');
    assert.deepEqual(section.grid.columns, ['Vínculo','Tipo','Objeto','Coluna']);
    assert.equal(section.grid.rows.length, section.targets.length);
    const matches = section.grid.rows.flatMap(([dir, label, target, col], index) =>
      dir === direction && label === type && target === name && (field === undefined || field === col) ? [index] : []);
    assert.ok(matches.length, [detail.name, direction, type, name, field].join(' '));
    for (const i of matches) assert.deepEqual(section.targets[i], kind ? { kind, name } : null);
  }
  const catalog = await read({ mode: 'catalog' });
  assert.ok(catalog.metadata.version && catalog.metadata.ods);
  assert.ok(catalog.metadata.pages > 0 && catalog.metadata.pageSize > 0);
  assert.equal(catalog.metadata.allocatedBytes, catalog.metadata.pages * catalog.metadata.pageSize);
  const clients = await read({ mode: 'search', term: '  cLieNtes  ' });
  assert.equal(clients.truncated, false);
  assert.deepEqual(clients.hits[0], { kind:'table', name:'CLIENTES', column:null });
  assert.ok(clients.hits.some(hit => hit.kind === 'view' && hit.name === 'V_CLIENTES' && hit.column === null));
  assert.ok(clients.hits.some(hit => hit.kind === 'index' && hit.name === 'IDX_CLIENTES_NOME'));
  const names = await read({ mode:'search', term:'nome' });
  assert.ok(names.hits.some(hit => hit.kind === 'table' && hit.name === 'CLIENTES' && hit.column === 'NOME'));
  assert.ok(names.hits.some(hit => hit.kind === 'view' && hit.name === 'V_CLIENTES' && hit.column === 'NOME'));
  assert.ok(names.hits.some(hit => hit.kind === 'domain' && hit.name === 'D_NOME' && hit.column === null));
  assert.deepEqual((await read({ mode:'search', term:'  nome COMpleto  ' })).hits,
    [{ kind:'table', name:'Cadastro auxiliar', column:'Nome completo' }]);
  assert.deepEqual((await read({ mode:'search', term:'Cadastro auxiliar' })).hits,
    [{ kind:'table', name:'Cadastro auxiliar', column:null }]);
  const capped = await read({ mode:'search', term:'campo_busca_' });
  assert.equal(capped.hits.length, 50);
  assert.ok(capped.truncated);
  assert.equal(capped.hits.at(-1).column, 'CAMPO_BUSCA_49');
  for (const term of ['%', 'CLI_NTES', 'São José', 'FIM_DO_COMENTARIO']) {
    assert.deepEqual(await read({ mode:'search', term }), { hits:[], truncated:false });
  }
  for (const [kind, name] of Object.entries(objects)) {
    assert.ok(catalog.groups.find(group => group.kind === kind)?.names.includes(name));
    const detail = await read({ mode: 'object', object: { kind, name } });
    assert.ok(detail.sections.length);
    assert.equal(detail.sections.some(s => s.key === 'dependencies'), ['table','view','procedure'].includes(kind));
    if (kind === 'table') {
      assert.deepEqual(detail.sections.map(section => section.key), ['columns', 'indexes', 'constraints', 'triggers', 'dependencies', 'ddl']);
      expectLink(detail, 'Usado por', 'Procedure', 'P_CONSULTA', 'procedure');
      expectLink(detail, 'Usado por', 'View', 'V_CLIENTES', 'view', 'NOME');
      expectLink(detail, 'Usado por', 'View', 'V_INTERNA', null);
      expectLink(detail, 'Usado por', 'Tabela', 'PEDIDOS', 'table', 'CLIENTE_ID → ID');
      const link = detail.relations.find(item => item.table === 'PEDIDOS');
      assert.equal(link.incoming, true);
      assert.deepEqual(link.fields, [{ local:'ID', remote:'CLIENTE_ID' }]);
      const children = await read({ mode:'rows', object:{kind:'table', name:link.table},
        selection:{ matches:[{ column:link.fields[0].remote, value:'1' }] } });
      assert.deepEqual(children.rows, [['1','1']]);
    }
    if (kind === 'view') expectLink(detail, 'Depende de', 'Tabela', 'CLIENTES', 'table', 'ID');
    if (kind === 'procedure') {
      assert.match(detail.sections.find(s => s.key === 'source').source, /COUNT/i);
      expectLink(detail, 'Depende de', 'Tabela', 'CLIENTES', 'table');
    }
  }
  const object = { kind: 'table', name: 'CLIENTES' };
  const orders = await read({ mode:'object', object:{ kind:'table', name:'PEDIDOS' } });
  expectLink(orders, 'Depende de', 'Tabela', 'CLIENTES', 'table', 'CLIENTE_ID → ID');
  assert.deepEqual(orders.relations.find(item => item.table === 'CLIENTES' && !item.incoming)?.fields,
    [{ local:'CLIENTE_ID', remote:'ID' }]);
  const inactiveRole = await read({ mode:'object', object }, { role:'' });
  expectLink(inactiveRole, 'Usado por', 'Procedure', 'P_CONSULTA', null);
  expectLink(inactiveRole, 'Usado por', 'View', 'V_CLIENTES', null);
  expectLink(inactiveRole, 'Usado por', 'Tabela', 'PEDIDOS', null);
  const other = await read({ mode:'object', object }, { database:secondDatabase });
  assert.ok(!other.sections.find(s => s.key === 'dependencies').grid.rows.some(row => row[2] === 'V_INTERNA'));
  await read({ mode:'object', object:{ kind:'view', name:'V_INTERNA' } }, { database:secondDatabase }, 17);
  const later = await read({ mode: 'names', kind: 'table', after: 'CLIENTES' });
  assert.ok(later.names.includes('PRODUTOS') && !later.names.includes('CLIENTES'));
  const long = await read({ mode: 'object', object: { kind: 'procedure', name: 'P_EXTENSA' } });
  const empty = long.sections.find(s => s.key === 'dependencies');
  assert.deepEqual(empty.grid.rows, []);
  assert.deepEqual(empty.targets, []);
  assert.match(long.sections.find(s => s.key === 'source').source, /FIM_DO_COMENTARIO/);
  const first = await read({ mode: 'rows', object, selection: { where: { column: 'NOME', value: 'Comércio São José' } } });
  assert.deepEqual(first.rows, [['1', 'Comércio São José']]);
  const second = await read({ mode: 'rows', object }, { database: secondDatabase });
  assert.deepEqual(second.rows, [['1', 'Pesquisa Açucena']]);
  await read({ mode: 'rows', object: { kind: 'table', name: 'ALHEIA' } }, {}, 16);
  await read({ mode: 'rows', object, selection: { columns: ['INEXISTENTE'] } }, {}, 17);
  const special = { kind: 'table', name: 'Edição' };
  for (const charset of ['WIN1252', 'UTF8']) {
    assert.deepEqual(await read({ mode:'search', term:'RÓTulo' }, { charset }), {
      hits:[{ kind:'table', name:'Edição', column:'Rótulo' }], truncated:false,
    });
    const exact = await read({ mode: 'rows', object: special, selection: { where: { column: 'Rótulo', value: 'João' } } }, { charset });
    assert.deepEqual(exact.rows, [['9007199254740993', 'João', null]]);
  }
  console.log('Catálogo, busca literal, detalhes de dez tipos, dependências nos dois sentidos, duas conexões, permissões e valores acentuados/exatos validados.');
}
