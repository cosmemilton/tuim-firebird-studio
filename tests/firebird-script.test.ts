import assert from 'node:assert/strict';
import test from 'node:test';
import type { FirebirdExportField as Field, FirebirdExportTarget, FirebirdGrid } from '../src/lib/firebird-catalog';
import { exportColumns, exportRows } from '../src/lib/firebird-export';
import { generateScript, scriptCompatibility, type ScriptMapping, type ScriptMode } from '../src/lib/firebird-script';

function field(name: string, type = 'INTEGER', extra: Partial<Field> = {}): Field {
  const charset = /CHAR/.test(type) ? 'UTF8' : null;
  return { name, type, primary:false, required:false, hasDefault:false, identity:false, computed:false,
    editable:true, charset, collation:charset, ...extra };
}
function sample(fields: Field[], rows: FirebirdGrid['rows']): FirebirdGrid {
  return { columns:fields.map(f => f.name), sourceFields:fields, rows, truncated:false };
}
function map(source: number, target: string, match = false, write = !match): ScriptMapping {
  return { source, target, write, match };
}
function success(result: ReturnType<typeof generateScript>) {
  if (!result.ok) assert.fail(result.message);
  return result.text;
}
function reject(result: ReturnType<typeof generateScript>, message?: RegExp) {
  assert.equal(result.ok, false);
  if (message) assert.match(result.message, message);
  assert.ok(!('text' in result));
}

const target: FirebirdExportTarget = { name:'Meus "Dados"', fields:[
  field('Chave A','INTEGER',{primary:true}), field('Chave B','BIGINT',{primary:true}),
  field('Rótulo','VARCHAR(50)',{required:true}), field('Total','NUMERIC(22, 4)'), field('obs','VARCHAR(16)'),
], uniqueKeys:[['Rótulo','obs']] };
const grid = sample([
  field('ROTULO','VARCHAR(32)'), field('ID','BIGINT'), field('FILIAL'), field('SALDO','NUMERIC(22, 4)'),
  field('ANOTACAO','VARCHAR(16)'),
], [
  ["D'Ávila",'9223372036854775807','1','123456789012345678.0120','00023'],
  ['','-9223372036854775808','2','-0.0100',null],
]);
const update = [map(2,'Chave A',true),map(1,'Chave B',true),map(0,'Rótulo'),map(3,'Total'),map(4,'obs')];
const upsert = update.map(item => ({ ...item, write:true }));
const insert = upsert.map(item => ({ ...item, match:false }));

test('a geração mantém avisos, ordem e quebras de linha nos três modos sem reter chaves entre chamadas', () => {
  const id = field('ID', 'INTEGER', { primary:true, identity:true });
  const name = field('NOME', 'VARCHAR(16)');
  const input = { grid: sample([id, name], [['7', 'Luz']]), target: { name:'T', fields:[id, name], uniqueKeys:[] } };
  const header = '-- Amostra de 1 registro(s), 2 de 2 coluna(s).\n';
  const identity = '-- Identidade BY DEFAULT preservada. Revise a sequência no destino antes de importar.\n';
  const assignments = [map(0, 'ID', true, true), map(1, 'NOME')];
  const expected = '"T" ("ID", "NOME") VALUES (7, \'Luz\')';
  assert.equal(success(generateScript({ ...input, mode:'insert', mapping:assignments })), header + identity + 'INSERT INTO ' + expected + ';\n');
  assert.equal(success(generateScript({ ...input, mode:'upsert', mapping:assignments })), header + identity + 'UPDATE OR INSERT INTO ' + expected + ' MATCHING ("ID");\n');
  assert.equal(success(generateScript({ ...input, mode:'update', mapping:[map(0, 'ID', true), map(1, 'NOME')] })),
    header + 'UPDATE "T" SET "NOME" = \'Luz\' WHERE "ID" = 7;\n');
});

test('INSERT mapeia por posição em outro destino e mantém nomes delimitados, precisão, zeros e NULL', () => {
  const text = success(generateScript({ mode:'insert', grid:{ ...grid, truncated:true }, target, mapping:insert }));
  assert.ok(text.includes('INSERT INTO "Meus ""Dados""" ("Chave A", "Chave B", "Rótulo", "Total", "obs") VALUES (1, 9223372036854775807, \'D\'\'Ávila\', 123456789012345678.0120, \'00023\');'));
  assert.ok(text.includes("VALUES (2, -9223372036854775808, '', -0.0100, NULL);"));
  assert.match(text, /Há mais registros/);
  assert.doesNotMatch(text, /COMMIT|ROLLBACK/);
  const simple = { name:'T', fields:[field('A')], uniqueKeys:[] };
  const input = { target:simple, grid, mapping:[map(2,'A')] };
  assert.match(success(generateScript({ mode:'insert', ...input })), /INSERT INTO "T" \("A"\) VALUES \(1\);/);
  reject(generateScript({ mode:'update', ...input }), /chave primária ou única completa/);
  reject(generateScript({ mode:'upsert', ...input }), /chave primária ou única completa/);
});

test('UPDATE separa SET e WHERE, UPDATE OR INSERT inclui MATCHING completo e os valores da chave', () => {
  const sql = success(generateScript({ mode:'update', grid, target, mapping:update }));
  assert.ok(sql.includes('UPDATE "Meus ""Dados""" SET "Rótulo" = \'D\'\'Ávila\', "Total" = 123456789012345678.0120, "obs" = \'00023\' WHERE "Chave A" = 1 AND "Chave B" = 9223372036854775807;'));
  const text = success(generateScript({ mode:'upsert', grid, target, mapping:upsert }));
  assert.match(text, /UPDATE OR INSERT INTO "Meus ""Dados""" \("Chave A", "Chave B", "Rótulo", "Total", "obs"\)/);
  assert.ok(text.includes('MATCHING ("Chave A", "Chave B");'));
  reject(generateScript({ mode:'update', grid, target, mapping:upsert }), /SET/);
  reject(generateScript({ mode:'upsert', grid, target, mapping:update }), /MATCHING/);
  reject(generateScript({ mode:'update', grid, target, mapping:update.slice(0,2) }), /gravar/);
  for (const mode of ['update','upsert'] as const) {
    const mapping = mode === 'update' ? update : upsert;
    reject(generateScript({ mode, grid, target, mapping:mapping.slice(1) }), /chave primária ou única completa/);
    reject(generateScript({ mode, grid, target, mapping:[...mapping.slice(0, 3), map(3,'Total',true,mode === 'upsert')] }));
    const duplicate = { ...grid, rows:[grid.rows[0], ['Outra','+9223372036854775807','001',null,null]] };
    reject(generateScript({ mode, grid:duplicate, target, mapping }), /repetida/);
    duplicate.rows[1][1] = null;
    reject(generateScript({ mode, grid:duplicate, target, mapping }), /NULL/);
  }
});

test('INSERT recusa PK duplicada e UNIQUE completa repetida, inclusive zeros, escala e espaços de preenchimento', () => {
  const input = { mode:'insert' as const, grid, target, mapping:insert };
  const repeated = { ...grid, rows:[['A','2','3',null,null], ['B','+002','03',null,null]] };
  reject(generateScript({ ...input, grid:repeated }), /Chave repetida/);
  const unique = { ...grid, rows:[['A','1','2',null,'B'], ['A ','1','3',null,'B ']] };
  reject(generateScript({ ...input, grid:unique }), /Chave repetida/);
  const optional = { ...grid, rows:[['A','1','2',null,null], ['A','1','3',null,null]] };
  assert.ok(generateScript({ ...input, grid:optional }).ok);
  const amount = { ...grid, rows:[['A','1','2','0.10',null], ['B','1','3','00.1000',null]] };
  reject(generateScript({ ...input, grid:amount, target:{ ...target, uniqueKeys:[['Total']] } }), /Chave repetida/);
  reject(generateScript({ mode:'insert', grid, target:{ name:'T', fields:[field('K','VARCHAR(50)',{primary:true,collation:'UNICODE_CI'})],
    uniqueKeys:[] }, mapping:[map(0,'K')] }), /collation/);
});

test('aceita UNIQUE composta comprovada e rejeita alteração da PK no SET ou correspondências ambíguas', () => {
  const mapping = [map(0,'Rótulo',true),map(4,'obs',true),map(3,'Total')];
  const data = { ...grid, rows:[grid.rows[0]] };
  const input = { mode:'update' as const, grid:data, target, mapping };
  assert.ok(success(generateScript(input)).includes('"Rótulo" = \'D\'\'Ávila\' AND "obs" = \'00023\';'));
  reject(generateScript({ ...input, mapping:[...mapping,map(2,'Chave A')] }), /primária/);
  reject(generateScript({ ...input, grid }), /NULL/);
  reject(generateScript({ ...input, mapping:mapping.slice(1) }), /chave primária ou única completa/);
  reject(generateScript({ ...input, target:{ ...target, uniqueKeys:[] } }));
  reject(generateScript({ ...input, target:{ ...target, uniqueKeys:[['Rótulo','Rótulo']] } }));
  reject(generateScript({ ...input, grid:{ ...grid, rows:[grid.rows[0],["D'Ávila ",null,null,null,'00023  ']] } }), /repetida/);
  for (const collation of [null,'UNICODE_CI_AI']) {
    const fields = target.fields.map(f => f.name === 'Rótulo' ? { ...f, collation } : f);
    reject(generateScript({ ...input, target:{ ...target, fields } }), /collation/);
  }
});

test('geradas e obrigatórias respeitam o modo, DEFAULT e a identidade usada apenas na busca', () => {
  const fields = [field('ID','INTEGER',{primary:true, identity:true, identityAlways:true, editable:false}),
    field('NOME','VARCHAR(50)',{required:true}), field('GERADA','INTEGER',{computed:true, required:true}),
    field('PADRAO','INTEGER',{required:true, hasDefault:true})];
  const destination = { name:'T', fields, uniqueKeys:[] };
  const input = { grid, target:destination };
  const key = map(2,'ID',true);
  const name = map(0,'NOME');
  const sql = success(generateScript({ ...input, mode:'update', mapping:[name,key] }));
  assert.match(sql, /WHERE "ID" = 1/);
  assert.doesNotMatch(sql, /GERADA|PADRAO/);
  assert.match(success(generateScript({ ...input, mode:'insert', mapping:[name] })), /novas identidades/);
  reject(generateScript({ ...input, mode:'insert', mapping:[name,map(2,'ID')] }), /ALWAYS/);
  reject(generateScript({ ...input, mode:'upsert', mapping:[name,map(2,'ID',true,true)] }), /ALWAYS/);
  reject(generateScript({ ...input, mode:'insert', mapping:[name,map(2,'GERADA')] }), /calculada/);
  const defaults = { ...destination, fields:fields.map(f => ({ ...f, identityAlways:false })) };
  reject(generateScript({ target:defaults, grid, mode:'insert', mapping:[map(2,'ID')] }), /obrigatória NOME/);
  reject(generateScript({ target:defaults, grid, mode:'upsert', mapping:[map(2,'ID',true,true)] }), /obrigatória NOME/);
  assert.match(success(generateScript({ target:defaults, grid, mode:'insert', mapping:[name,map(2,'ID')] })), /BY DEFAULT/);
  reject(generateScript({ ...input, mode:'insert', mapping:[map(4,'NOME')] }), /NULL/);
});

test('tipos sem representação exata, redução de tamanho, escala e faixa são bloqueados', () => {
  const compatible = (a:string, b:string) => scriptCompatibility(field('A',a),field('B',b));
  assert.equal(compatible('SMALLINT','BIGINT'), undefined);
  assert.equal(compatible('DECIMAL(10,2)','NUMERIC(12, 4)'), undefined);
  assert.equal(compatible('VARCHAR(32)','VARCHAR(50)'), undefined);
  for (const unsupported of ['DOUBLE PRECISION','FLOAT','DECFLOAT(34)','BLOB SUB_TYPE TEXT','BLOB SUB_TYPE 0',
    'INTEGER [Array]','TIMESTAMP WITH TIME ZONE','Tipo 55','NUMERIC(39,0)','NUMERIC(3, 4)']) {
    assert.ok(compatible(unsupported, unsupported));
  }
  assert.ok(scriptCompatibility(undefined,field('X')));
  assert.ok(scriptCompatibility(field('X','CHAR(5)',{charset:'OCTETS'}), field('Y','CHAR(5)')));
  for (const [a,b] of [['VARCHAR(40)','VARCHAR(10)'],['BIGINT','INTEGER'],['DATE','TIME'],['INTEGER','VARCHAR(20)'],
    ['DECIMAL(10,4)','DECIMAL(12,2)'],['DECIMAL(10,2)','DECIMAL(10,4)']]) assert.ok(compatible(a,b));
});

function single(type: string, value: string, source: Partial<Field> = {}, dest: Partial<Field> = {}) {
  const fields = [field('A',type,source)];
  return generateScript({ mode:'insert', target:{ name:'T', fields:[field('B',type,dest)], uniqueKeys:[] },
    grid:sample(fields,[[value]]), mapping:[map(0,'B')] });
}

test('valores inválidos, abreviados ou sem conversão segura impedem a saída inteira', () => {
  for (const value of ['[Binário]', '[Array]', 'a\0b', '�', '\ud800', '🙂'.repeat(512)+'…']) {
    reject(single('VARCHAR(600)',value));
  }
  assert.ok(single('VARCHAR(512)','🙂'.repeat(512)).ok);
  assert.ok(single('VARCHAR(8)','D’Ávila',{charset:'WIN1252'}).ok);
  assert.ok(single('VARCHAR(8)','Coração',{}, {charset:'WIN1252'}).ok);
  assert.ok(single('VARCHAR(8)','ABC',{charset:'NONE'}).ok);
  reject(single('VARCHAR(8)','á',{charset:'NONE'}));
  reject(single('VARCHAR(8)','🙂',{}, {charset:'WIN1252'}));
  reject(single('VARCHAR(2)','abc'));
  assert.ok(success(single('VARCHAR(30)',"O'Neil; --")).includes("'O''Neil; --'"));
  for (const [type,value] of [['INTEGER','1); DELETE FROM T'],['INTEGER','1e2'],['SMALLINT','32768'],
    ['BIGINT','-9223372036854775809'],['INT128','170141183460469231731687303715884105728'],
    ['NUMERIC(3, 2)','10.00'],['DECIMAL(18, 3)','0.0001'],['DATE','2023-02-29'],['TIME','24:00:00'],
    ['BOOLEAN','1'],['TIMESTAMP','2024-02-29 01:02:03.12345']]) reject(single(type,value));
  assert.ok(single('TIMESTAMP','2024-02-29 23:59:59.1234').ok);
  assert.match(success(single('BOOLEAN','true')), /VALUES \(TRUE\)/);
  assert.match(success(single('INT128','170141183460469231731687303715884105727')), /170141183460469231731687303715884105727/);
});

test('recusa metadados ausentes, nomes errados, origem ou destino repetidos e mapeamento vazio', () => {
  const input = { mode:'insert' as ScriptMode, grid, target, mapping:insert };
  reject(generateScript({ ...input, mode:'delete' as ScriptMode }));
  reject(generateScript({ ...input, grid:{ ...grid, sourceFields:undefined } }));
  reject(generateScript({ ...input, grid:{ ...grid, rows:[] } }));
  reject(generateScript({ ...input, grid:{ ...grid, rows:[['1']] } }));
  reject(generateScript({ ...input, grid:{ ...grid, columns:[...grid.columns].reverse() } }));
  reject(generateScript({ ...input, target:{ ...target, name:'A\0B' } }));
  reject(generateScript({ ...input, target:{ ...target, fields:[...target.fields,target.fields[0]] } }));
  for (const mapping of [[], [...insert,map(2,'obs')], [...insert.slice(0,4),map(4,'Total')],
    [...insert.slice(0,4),map(0,'obs')], [...insert.slice(0,4),map(4,'OBS')], [...insert.slice(0,4),map(-1,'obs')]]) {
    reject(generateScript({ ...input, mapping }));
  }
});

test('projeções repetidas ficam inequívocas em CSV, respeitam a posição e não geram DML', () => {
  const duplicate = sample([field('A'),field('A'),field('A [1]')], [['10','20','30']]);
  const csv = exportColumns(duplicate, undefined, undefined, 'csv');
  const names = csv.map(item => item.name);
  assert.equal(new Set(names).size, 3);
  assert.equal(names[2], 'A [1]');
  assert.deepEqual(exportRows({ name:'T', grid:duplicate, format:'csv', header:false, columns:[names[1],names[0]] }),
    { ok:true, text:'"20";"10"\r\n' });
  const partial = { ...duplicate, rows:[['[Binário]','20','30']] };
  assert.deepEqual(exportRows({ name:'T', grid:partial, format:'csv', header:false, columns:[names[1]] }),
    { ok:true, text:'"20"\r\n' });
  reject(exportRows({ name:'T', grid:duplicate, format:'csv', columns:['A'] }));
  reject(exportRows({ name:'T', grid:duplicate }));
  reject(generateScript({ mode:'insert', grid:duplicate, target, mapping:insert }));
});
