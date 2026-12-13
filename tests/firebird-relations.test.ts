import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { catalogPresence, type FirebirdCatalog, type FirebirdObjectDetail, type FirebirdObjectRef } from '../src/lib/firebird-catalog';

type Query = (sql: string, params: (string | number)[]) => Promise<{ rows: unknown[][]; truncated: boolean }>;
const { kindQuery } = require('../scripts/firebird-catalog.cjs');

test('um destino fora da página atual precisa de verificação antes de reutilizar uma aba', () => {
  const catalog: FirebirdCatalog = {
    metadata: { version:null, ods:null, pageSize:null, pages:null, allocatedBytes:null, dialect:null, charset:null },
    groups: [{kind:'table', count:2, names:['A']}, {kind:'view', count:1, names:['B']}],
  };
  const target = {kind:'table', name:'B'} as const;
  assert.equal(catalogPresence(catalog,target),'unconfirmed');
  assert.equal(catalogPresence(catalog,{kind:'view',name:'B'}),'listed');
  assert.equal(catalogPresence(catalog,{kind:'procedure',name:'B'}),'missing');
  catalog.groups[0].names.push('C');
  assert.equal(catalogPresence(catalog,target),'missing');
  assert.equal(catalogPresence(catalog,{kind:'table',name:'C'}),'listed');
});
const { addRelations } = require('../scripts/firebird-catalog-relations.cjs') as {
  addRelations: (query: Query, object: FirebirdObjectRef, detail: FirebirdObjectDetail, kind: typeof kindQuery) => Promise<void>;
};

test('os destinos exigem catálogo e autorização para o tipo certo em uma única consulta de dependências', async t => {
  // Minimal in-memory catalog. Only the two Firebird session variables are substituted.
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE RDB$DEPENDENCIES (RDB$DEPENDENT_NAME, RDB$DEPENDENT_TYPE, RDB$DEPENDED_ON_NAME, RDB$DEPENDED_ON_TYPE, RDB$FIELD_NAME, RDB$PACKAGE_NAME);
    CREATE TABLE RDB$USER_PRIVILEGES (RDB$RELATION_NAME, RDB$OBJECT_TYPE, RDB$PRIVILEGE, RDB$USER, RDB$USER_TYPE, RDB$FIELD_NAME);
    CREATE TABLE RDB$RELATIONS (RDB$RELATION_NAME, RDB$VIEW_BLR, RDB$SYSTEM_FLAG, RDB$OWNER_NAME);
    CREATE TABLE RDB$PROCEDURES (RDB$PROCEDURE_NAME, RDB$PACKAGE_NAME, RDB$SYSTEM_FLAG, RDB$OWNER_NAME);
    CREATE TABLE RDB$FUNCTIONS (RDB$FUNCTION_NAME, RDB$PACKAGE_NAME, RDB$SYSTEM_FLAG, RDB$OWNER_NAME);
    INSERT INTO RDB$RELATIONS VALUES
      ('Própria', NULL, 0, 'ANA'), ('Direta', NULL, 0, 'ADMIN'), ('Sem acesso', NULL, 0, 'ADMIN'),
      ('Ignorada', NULL, 1, 'ANA'), ('Alheia', NULL, 0, 'ADMIN'), ('Papel inativo', NULL, 0, 'ADMIN'),
      ('Tipo errado', NULL, 0, 'ADMIN'), ('Sem leitura', NULL, 0, 'ADMIN'), ('View pública', 1, 0, 'ADMIN');
    INSERT INTO RDB$FUNCTIONS VALUES ('F', NULL, 0, 'ADMIN'), ('F_PRIVADA', 'PACOTE', 0, 'ANA');
    INSERT INTO RDB$PROCEDURES VALUES ('P_CHAMA', NULL, 0, 'ADMIN');
    INSERT INTO RDB$USER_PRIVILEGES VALUES
      ('Direta', 0, 'S', 'ANA', 8, NULL), ('F', 15, 'X', 'CONSULTA', 13, NULL),
      ('View pública', 0, 'S', 'PUBLIC', 8, NULL), ('P_CHAMA', 5, 'X', 'PUBLIC', 8, NULL),
      ('Ausente', 0, 'S', 'ANA', 8, NULL), ('Tipo errado', 5, 'S', 'ANA', 8, NULL),
      ('Papel inativo', 0, 'S', 'OUTRO', 13, NULL), ('Alheia', 0, 'S', 'ANA', 5, NULL),
      ('Sem leitura', 0, 'U', 'ANA', 8, NULL);
  `);
  const object = { kind:'procedure', name:"P d'água" } as const;
  const detail: FirebirdObjectDetail = { ...object, sections:[{ key:'source', label:'Fonte' }] };
  const edge = db.prepare('INSERT INTO RDB$DEPENDENCIES VALUES (?, ?, ?, ?, ?, ?)');
  for (const name of ['Própria', 'Direta', 'Sem acesso', 'Ignorada', 'Alheia', 'Papel inativo', 'Tipo errado', 'Sem leitura', 'Ausente', 'própria']) {
    edge.run(object.name, 5, name, 0, 'ID', null);
  }
  edge.run(object.name, 5, 'View pública', 1, null, null);
  edge.run(object.name, 5, 'F', 15, null, null);
  edge.run(object.name, 5, 'F_PRIVADA', 15, null, null);
  edge.run('P_CHAMA', 5, object.name, 5, null, null);
  edge.run('P_CHAMA', 5, object.name, 5, null, 'PACOTE');
  edge.run('Pacote', 19, object.name, 5, null, null);
  edge.run(object.name, 5, 'Pacote', 18, null, null);
  edge.run('TR', 2, object.name, 5, null, null);
  let calls = 0;
  await addRelations(async (sql, params) => {
    calls++;
    assert.ok(!sql.includes(object.name));
    assert.deepEqual(params, [object.name, 5, object.name, 5]);
    const statement = db.prepare(sql.replaceAll('CURRENT_USER', "'ANA'").replaceAll('CURRENT_ROLE', "'CONSULTA'"));
    return { rows:statement.all(...params).map(row => Object.values(row)), truncated:false };
  }, object, detail, kindQuery);
  assert.equal(calls, 1);
  assert.deepEqual(detail.sections.map(section => section.key), ['source','dependencies']);
  const { grid, targets } = detail.sections[1];
  assert.ok(grid && targets);
  assert.equal(grid.rows.length, 15);
  assert.equal(targets.length, grid.rows.length);
  const allowed = new Map([['Própria','table'], ['Direta','table'], ['View pública','view'], ['P_CHAMA','procedure'], ['F','function']]);
  for (const [i, [direction, type, name, column]] of grid.rows.entries()) {
    assert.ok(name && name !== 'Pacote');
    assert.equal(direction, ['P_CHAMA','TR'].includes(name) ? 'Usado por' : 'Depende de');
    assert.equal(column, type === 'Tabela' ? 'ID' : null);
    assert.deepEqual(targets[i], allowed.has(name) ? { kind:allowed.get(name), name } : null, name);
  }
  assert.equal(targets.filter(Boolean).length, allowed.size);
});

test('uma FK composta mantém os pares mestre/detalhe e nunca usa um fragmento de chave truncada', async () => {
  for (const truncated of [false, true]) {
    const detail: FirebirdObjectDetail = { kind:'table', name:'FILHA', sections:[{ key:'ddl', label:'DDL' }] };
    let calls = 0;
    await addRelations(async (sql, params) => {
      calls++;
      if (sql.includes('RDB$DEPENDENCIES')) return { rows:[], truncated:false };
      assert.match(sql, /RDB\$REF_CONSTRAINTS/);
      assert.deepEqual(params, ['FILHA','FILHA']);
      const keys = [
        ['FK1', 'FILHA', 'EMPRESA_ID', 'PAI', 'EMPRESA', 'FILHA', 'PAI'],
        ['FK1', 'FILHA', 'CLIENTE_ID', 'PAI', 'ID', 'FILHA', 'PAI'],
        ['FK2', 'NETA', 'FILHA_ID', 'FILHA', 'ID', null, 'FILHA'],
      ];
      return { rows:truncated ? keys.slice(0, 1) : keys, truncated };
    }, detail, detail, kindQuery);
    assert.equal(calls, 2);
    const section = detail.sections[0];
    assert.equal(section.key, 'dependencies');
    assert.equal(section.grid?.truncated, truncated);
    if (truncated) {
      assert.equal(detail.relations, undefined);
      continue;
    }
    assert.deepEqual(detail.relations?.[0].fields, [
      { local:'EMPRESA_ID', remote:'EMPRESA' }, { local:'CLIENTE_ID', remote:'ID' },
    ]);
    assert.deepEqual(section.grid?.rows, [
      ['Depende de','Tabela','PAI','EMPRESA_ID → EMPRESA'], ['Depende de','Tabela','PAI','CLIENTE_ID → ID'],
      ['Usado por','Tabela','NETA','FILHA_ID → ID'],
    ]);
    assert.deepEqual(section.targets, [{ kind:'table', name:'PAI' }, { kind:'table', name:'PAI' }, null]);
  }
});
