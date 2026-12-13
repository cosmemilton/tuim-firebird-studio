import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';

type Query = (sql: string, params: string[], limit: number) => Promise<{ rows: unknown[][]; truncated: boolean }>;
type Impact = { type: string; object: string };
const { domainImpact, columnImpact, columnsImpact, assertDomainNotNull } = require('../scripts/firebird-catalog-impact.cjs') as {
  domainImpact: (query: Query, domain: string) => Promise<Impact[]>;
  columnImpact: (query: Query, table: string, column: string) => Promise<Impact[]>;
  columnsImpact: (query: Query, table: string, columns: string[]) => Promise<Impact[]>;
  assertDomainNotNull: (query: Query, domain: string, major: number) => Promise<void>;
};

// Only the Firebird paging clause is translated. All joins, predicates, bound
// identifiers, ordering and exclusions run against this private catalog.
function catalog(t: TestContext, version = '3.0.12') {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE RDB$RELATIONS(RDB$RELATION_NAME, RDB$VIEW_BLR);
    CREATE TABLE RDB$RELATION_FIELDS(RDB$RELATION_NAME, RDB$FIELD_NAME, RDB$FIELD_SOURCE);
    CREATE TABLE RDB$INDICES(RDB$INDEX_NAME, RDB$RELATION_NAME);
    CREATE TABLE RDB$INDEX_SEGMENTS(RDB$INDEX_NAME, RDB$FIELD_NAME);
    CREATE TABLE RDB$RELATION_CONSTRAINTS(RDB$CONSTRAINT_NAME, RDB$CONSTRAINT_TYPE, RDB$RELATION_NAME, RDB$INDEX_NAME);
    CREATE TABLE RDB$REF_CONSTRAINTS(RDB$CONSTRAINT_NAME, RDB$CONST_NAME_UQ);
    CREATE TABLE RDB$DEPENDENCIES(RDB$DEPENDENT_TYPE, RDB$DEPENDENT_NAME, RDB$PACKAGE_NAME, RDB$DEPENDED_ON_TYPE, RDB$DEPENDED_ON_NAME, RDB$FIELD_NAME);
    CREATE TABLE RDB$CHECK_CONSTRAINTS(RDB$TRIGGER_NAME, RDB$CONSTRAINT_NAME);
    CREATE TABLE RDB$PROCEDURE_PARAMETERS(RDB$PROCEDURE_NAME, RDB$PACKAGE_NAME, RDB$RELATION_NAME, RDB$FIELD_NAME, RDB$FIELD_SOURCE);
    CREATE TABLE RDB$FUNCTION_ARGUMENTS(RDB$FUNCTION_NAME, RDB$PACKAGE_NAME, RDB$RELATION_NAME, RDB$FIELD_NAME, RDB$FIELD_SOURCE);
  `);
  const calls: string[] = [];
  const query: Query = async (sql, params, limit) => {
    calls.push(sql);
    if (sql.includes('ENGINE_VERSION')) return { rows:[[version]], truncated:false };
    if (sql.startsWith('SELECT FIRST 1 1')) sql = sql.replace('FIRST 1 ', '') + ' LIMIT 1';
    else if (limit !== 65536) assert.match(sql, /ORDER BY [\d,]+ ROWS \d+ TO \d+$/);
    const stmt = db.prepare(sql.replace(/ ROWS (\d+) TO (\d+)$/, (_, start, end) => {
      assert.equal(Number(end) - Number(start), limit);
      return ' LIMIT ' + (limit + 1) + ' OFFSET ' + (Number(start) - 1);
    }));
    stmt.setReturnArrays(true);
    const rows = stmt.all(...params) as unknown as unknown[][];
    return { rows:rows.slice(0, limit), truncated:rows.length > limit };
  };
  return { db, query, calls };
}

test('domínio inclui 3.217 referências, inclusive a dependência na última página, em lotes', async t => {
  const { db, query, calls } = catalog(t);
  const domain = "D'VALOR";
  const field = db.prepare("INSERT INTO RDB$RELATION_FIELDS VALUES ('ITEM_VENDA', ?, ?)");
  db.exec("INSERT INTO RDB$RELATIONS VALUES ('ITEM_VENDA',NULL)");
  for (let index=3217; index>0; index--) field.run('VALOR_' + String(index).padStart(4,'0'), domain);
  db.exec("INSERT INTO RDB$DEPENDENCIES VALUES (5,'P_FINAL',NULL,0,'ITEM_VENDA','VALOR_3217')");
  const all = await domainImpact(query, domain);
  assert.equal(all.length, 3218);
  for (let index=0; index<3217; index++) {
    assert.deepEqual(all[index], {type:'Coluna da tabela', object:'ITEM_VENDA.VALOR_' + String(index+1).padStart(4,'0')});
  }
  assert.deepEqual(all.at(-1), {type:'Procedure', object:'P_FINAL'});
  assert.equal(calls.filter(sql => sql.includes('RDB$VIEW_BLR')).length, 7);
  assert.ok(calls.length < 20 && calls.every(sql => !sql.includes(domain)));
});

test('índices, chaves, CHECK, campos calculados e rotinas permanecem distintos por objeto', async t => {
  const { db, query } = catalog(t,'5.0.0');
  db.exec(`
    INSERT INTO RDB$RELATIONS VALUES ('ITEM',NULL), ('V_ITEM',1), ('Venda.2',NULL);
    INSERT INTO RDB$RELATION_FIELDS VALUES ('ITEM','ID','DM'), ('ITEM','OUTRO','DIFF'),
      ('ITEM','CALC','RDB$30'), ('V_ITEM','ID','DM'), ('Venda.2','ID','DM');
    INSERT INTO RDB$INDICES VALUES ('IDX','ITEM'), ('IDX2','ITEM');
    INSERT INTO RDB$INDEX_SEGMENTS VALUES ('IDX','ID'), ('IDX2','OUTRO');
    INSERT INTO RDB$RELATION_CONSTRAINTS VALUES ('PK_ITEM','PRIMARY KEY','ITEM','IDX'),
      ('FK_ITEM','FOREIGN KEY','PEDIDO','IDX3'),('VERIFICA','CHECK','ITEM',NULL);
    INSERT INTO RDB$REF_CONSTRAINTS VALUES ('FK_ITEM','PK_ITEM');
    INSERT INTO RDB$CHECK_CONSTRAINTS VALUES ('CHECK_2','VERIFICA'),('CHECK_3','VERIFICA');
    INSERT INTO RDB$DEPENDENCIES VALUES (1,'V_ITEM',NULL,0,'ITEM','ID'), (2,'TR_ID',NULL,0,'ITEM','ID'),
      (2,'CHECK_2',NULL,0,'ITEM','ID'),(2,'CHECK_3',NULL,0,'ITEM','ID'),
      (3,'RDB$30',NULL,0,'ITEM','ID'), (5,'P_DOM',NULL,9,'DM',NULL),
      (5,'P_OUTRO',NULL,0,'ITEM','OUTRO'), (6,'IDX_EXP',NULL,0,'ITEM','ID');
    INSERT INTO RDB$PROCEDURE_PARAMETERS VALUES ('P_DOM',NULL,NULL,NULL,'DM'),('P_COL',NULL,'ITEM','ID',NULL);
    INSERT INTO RDB$FUNCTION_ARGUMENTS VALUES ('F_DOM',NULL,NULL,NULL,'DM');
  `);
  const direct = [
    {type:'Índice', object:'IDX'}, {type:'Chave primária',object:'ITEM.PK_ITEM'},
    {type:'Chave estrangeira',object:'PEDIDO.FK_ITEM'}, {type:'View',object:'V_ITEM'},
    {type:'Trigger',object:'TR_ID'}, {type:'Restrição CHECK', object:'ITEM.VERIFICA'},
    {type:'Coluna calculada',object:'ITEM.CALC'}, {type:'Procedure',object:'P_COL'},
    {type:'Expressão de índice',object:'IDX_EXP'},
  ];
  assert.deepEqual(new Set(await columnImpact(query,'ITEM','ID')), new Set(direct));
  const all = await domainImpact(query,'DM');
  assert.equal(all.length,direct.length+5);
  assert.deepEqual(new Set(all),new Set([
    ...direct,{type:'Coluna da tabela', object:'ITEM.ID'}, {type:'Coluna da tabela', object:'"Venda.2".ID'},
    {type:'Coluna da view', object:'V_ITEM.ID'}, {type:'Procedure',object:'P_DOM'}, {type:'Função',object:'F_DOM'},
  ]));
  assert.deepEqual(await domainImpact(query,'AUSENTE'),[]);
});

test('uma rotina agrupada ou dependência não mapeada bloqueia sem expor o nome', async t => {
  const { db, query } = catalog(t);
  db.exec("INSERT INTO RDB$FUNCTION_ARGUMENTS VALUES ('PRIVADO','PKG',NULL,NULL,'DM')");
  await assert.rejects(domainImpact(query,'DM'), (e: Error & {schemaIssue?:boolean}) =>
    Boolean(e.schemaIssue && !/PKG|PRIVADO/.test(e.message)));
  db.exec("INSERT INTO RDB$DEPENDENCIES VALUES (658,'SEM_TIPO',NULL,9,'OUTRO',NULL)");
  await assert.rejects(domainImpact(query,'OUTRO'), {schemaIssue:true});
});

test('a reordenação cruza 802 campos com o catálogo da tabela em seis consultas, sem repetir objetos', async t => {
  const {db, query, calls} = catalog(t);
  const table = "T'ITEM";
  const columns = ['CAMPO_001', "CAMPO'002", ...Array.from({length:800}, (_,i) => 'ORD_' + i)];
  const insert = db.prepare("INSERT INTO RDB$RELATION_FIELDS VALUES (?, ?, 'DM')");
  for (const field of [...columns,'FIXO']) insert.run(table, field);
  insert.run('OUTRA','CAMPO_001');
  db.exec(`
    INSERT INTO RDB$INDICES VALUES ('IDX_MOV','T''ITEM'), ('IDX_FORA','T''ITEM');
    INSERT INTO RDB$INDEX_SEGMENTS VALUES ('IDX_MOV','CAMPO_001'), ('IDX_MOV','ORD_799'), ('IDX_FORA','FIXO');
    INSERT INTO RDB$DEPENDENCIES VALUES (1,'V_MOV',NULL,0,'T''ITEM','CAMPO_001'),
      (1,'V_MOV',NULL,0,'T''ITEM','CAMPO''002'), (2,'TR_ULTIMO',NULL,0,'T''ITEM','ORD_799'),
      (1,'V_FIXO',NULL,0,'T''ITEM','FIXO'), (2,'TR_FORA',NULL,0,'OUTRA','CAMPO_001');
    INSERT INTO RDB$PROCEDURE_PARAMETERS VALUES ('P_MOV',NULL,'T''ITEM','CAMPO_001','DM'),
      ('P_FORA','GRUPO','T''ITEM','FIXO','DM');
    INSERT INTO RDB$FUNCTION_ARGUMENTS VALUES ('F_MOV',NULL,'T''ITEM','CAMPO''002','DM'),
      ('F_FORA',NULL,'OUTRA','CAMPO_001','DM');
  `);
  assert.deepEqual(await columnsImpact(query,table,[]),[]);
  assert.equal(calls.length,0);
  const result = await columnsImpact(query,table,columns);
  assert.equal(calls.length,6);
  assert.ok(calls.every(sql => !sql.includes(table) && !sql.includes(columns[1])));
  assert.deepEqual(result, [
    {type:'Índice',object:'IDX_MOV'}, {type:'View',object:'V_MOV'}, {type:'Trigger',object:'TR_ULTIMO'},
    {type:'Procedure',object:'P_MOV'}, {type:'Função',object:'F_MOV'},
  ]);
  assert.deepEqual(await columnsImpact(query, table, [...columns,columns[0]].reverse()),result);
  await assert.rejects(columnsImpact(query,table,['FIXO']), {schemaIssue:true});
  await assert.rejects(columnsImpact(query,table,['AUSENTE']), /reposicionada/);
});

test('a última página de dependências integra o impacto da reordenação', async t => {
  const {db, query, calls} = catalog(t);
  db.exec("INSERT INTO RDB$RELATION_FIELDS VALUES ('ITEM','MOV','DM'), ('ITEM','OUTRO','DM')");
  const add = db.prepare("INSERT INTO RDB$DEPENDENCIES VALUES (1,?,NULL,0,'ITEM',?)");
  for (let n=0; n<500; n++) add.run('V_' + n,'OUTRO');
  add.run('V_Z','MOV');
  assert.deepEqual(await columnsImpact(query,'ITEM',['MOV']), [{type:'View',object:'V_Z'}]);
  assert.equal(calls.length,7);
});

test('versões não cobertas e coletas truncadas não produzem uma lista aparentemente completa', async t => {
  const {query,calls} = catalog(t,'2.5.9');
  await assert.rejects(domainImpact(query,'DM'), {schemaIssue:true});
  assert.equal(calls.length,1);
  await assert.rejects(columnImpact(async sql => sql.includes('ENGINE_VERSION')
    ? {rows:[['4.0.0']],truncated:false} : {rows:[],truncated:true},'T','C'), {schemaIssue:true});
});

test('NOT NULL do domínio verifica 24 tabelas de 100 campos em 24 leituras e encontra o último NULL', async t => {
  const {db, query, calls} = catalog(t);
  db.exec('ALTER TABLE RDB$RELATIONS ADD COLUMN RDB$RELATION_TYPE');
  const field = db.prepare("INSERT INTO RDB$RELATION_FIELDS VALUES (?, ?, 'DM')");
  const relation = db.prepare('INSERT INTO RDB$RELATIONS VALUES (?, NULL, 0)');
  const fields = Array.from({length:100}, (_,i) => 'CAMPO_' + String(i+1).padStart(3,'0'));
  for (let i=1; i<=24; i++) {
    const table = 'ITEM_' + String(i).padStart(2,'0');
    db.exec('CREATE TABLE ' + table + '(' + fields.join(',') + ')');
    db.exec('INSERT INTO ' + table + ' VALUES (' + fields.map(() => '1').join(',') + ')');
    relation.run(table);
    for (const col of fields) field.run(table,col);
  }
  await assertDomainNotNull(query, 'DM', 3);
  assert.equal(calls.length,25);
  db.exec('UPDATE ITEM_24 SET CAMPO_100=NULL');
  await assert.rejects(assertDomainNotNull(query,'DM',3), /NULL em ITEM_24\.CAMPO_100/);
  assert.ok(calls.length <= 57);
});

test('NOT NULL usa somente identificadores delimitados do catálogo, rejeita views e referências truncadas', async t => {
  const {db, query} = catalog(t);
  db.exec(`ALTER TABLE RDB$RELATIONS ADD COLUMN RDB$RELATION_TYPE;
    CREATE TABLE "A.""B" ("X"" Y" INTEGER);
    INSERT INTO RDB$RELATIONS VALUES ('A."B',NULL,0);
    INSERT INTO RDB$RELATION_FIELDS VALUES ('A."B','X" Y','D');
    INSERT INTO "A.""B" VALUES (1);`);
  await assertDomainNotNull(query,'D',5);
  db.exec('UPDATE "A.""B" SET "X"" Y" = NULL');
  await assert.rejects(assertDomainNotNull(query,'D',4), /NULL em "A\.""B"\."X"" Y"/);
  db.exec('UPDATE RDB$RELATIONS SET RDB$RELATION_TYPE=1');
  await assert.rejects(assertDomainNotNull(query,'D',3), /tabelas persistentes/);
  await assert.rejects(assertDomainNotNull(async () => ({rows:[],truncated:true}), 'D',3), {schemaIssue:true});
  await assert.rejects(assertDomainNotNull(query,'D',2), {schemaIssue:true});
});
