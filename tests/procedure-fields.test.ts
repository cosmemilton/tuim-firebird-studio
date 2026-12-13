import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { ProcedureLocal, ProcedureParam, ProcedureSnapshot } from '../src/lib/firebird-procedure';
import { renderLocals, updateLocals, type LocalRow } from '../src/lib/procedure-locals';
import { catalogIdentifier, formatType, parseType, type TypeFields } from '../src/lib/procedure-types';

const { declarations } = createRequire(import.meta.url)('../scripts/firebird-catalog-proc-psql.cjs') as {
  declarations(source: string): ProcedureLocal[];
};

test('tipos compostos mantêm seus atributos ao reabrir a declaração gerada', () => {
  const cases: [string, Partial<TypeFields>, string][] = [
    ['VARCHAR(20) CHARACTER SET "WIN1252"', {kind:'VARCHAR', length:'20', charset:'WIN1252'},
      'VARCHAR(20) CHARACTER SET WIN1252'],
    ['CHAR(8) CHARACTER SET "UTF8" COLLATE "UNICODE_CI"', {length:'8', charset:'UTF8', collation:'UNICODE_CI'},
      'CHAR(8) CHARACTER SET UTF8 COLLATE UNICODE_CI'],
    ['numeric(12,4)', {kind:'NUMERIC', precision:'12', scale:'4'}, 'NUMERIC(12, 4)'],
    ['DECIMAL(18)', {precision:'18', scale:'0'}, 'DECIMAL(18, 0)'],
    ['double precision', {kind:'DOUBLE PRECISION'}, 'DOUBLE PRECISION'],
    ['BLOB SUB_TYPE BINARY SEGMENT SIZE 1024', {kind:'BLOB', segment:'1024'}, 'BLOB SEGMENT SIZE 1024'],
    ['BLOB SUB_TYPE 1 SEGMENT SIZE 80 CHARACTER SET UTF8', {kind:'BLOB SUB_TYPE TEXT', segment:'80', charset:'UTF8'},
      'BLOB SUB_TYPE TEXT SEGMENT SIZE 80 CHARACTER SET UTF8'],
    ['"d.""Nome" COLLATE "pt.Br"', {kind:'Domínio', domain:'"d.""Nome"', collation:'"pt.Br"'},
      '"d.""Nome" COLLATE "pt.Br"'],
    ['TYPE OF "D. Texto"', {kind:'TYPE OF', domain:'"D. Texto"'}, 'TYPE OF "D. Texto"'],
    ['TYPE OF COLUMN "Itens.Venda"."Preço ""A""" COLLATE "pt BR"',
      {kind:'TYPE OF COLUMN', table:'"Itens.Venda"', column:'"Preço ""A"""', collation:'"pt BR"'},
      'TYPE OF COLUMN "Itens.Venda"."Preço ""A""" COLLATE "pt BR"'],
  ];
  for (const [source, attrs, expected] of cases) {
    const fields = parseType(source);
    assert.deepEqual(fields, {...fields, ...attrs}, source);
    assert.equal(formatType(fields), expected, source);
    assert.deepEqual(parseType(expected), fields, source);
  }
});

test('o catálogo distingue nomes de domínio de palavras da gramática de tipos', () => {
  assert.equal(catalogIdentifier('D_VALOR'), 'D_VALOR');
  assert.equal(catalogIdentifier('Lote "A"'), '"Lote ""A"""');
  assert.equal(parseType('INT').kind, 'INTEGER');
  for (const name of ['INT', 'COLUMN', 'TYPE', 'INTEGER']) {
    const sql = catalogIdentifier(name);
    assert.equal(sql, '"' + name + '"');
    assert.equal(parseType(sql).kind, 'Domínio');
    assert.equal(parseType('TYPE OF ' + sql).domain, sql);
  }
});

function fixture(source = '') {
  const snapshot: ProcedureSnapshot = {
    base:'fixture', version:'3.0.14', dependencies:[], locals:declarations(source),
    draft:{inputs:[], outputs:[], declarations:source, body:'BEGIN\nEND'},
  };
  const rows: LocalRow[] = snapshot.locals.map(origin => ({origin, param:origin.param}));
  return {snapshot, rows};
}

test('criar e reler variáveis distingue ausência de padrão, NULL e texto vazio', () => {
  const { snapshot } = fixture();
  const params: ProcedureParam[] = [
    {name:'V_ID', type:'INTEGER', notNull:false, defaultValue:null},
    {name:'V_QTD', type:'INTEGER', notNull:false, defaultValue:'NULL'},
    {name:'V_TXT', type:'VARCHAR(20)', notNull:true, defaultValue:"''"},
  ];
  const sql = renderLocals(snapshot, updateLocals([], params));
  assert.equal(sql, "DECLARE VARIABLE V_ID INTEGER;\nDECLARE VARIABLE V_QTD INTEGER = NULL;\n" +
    "DECLARE VARIABLE V_TXT VARCHAR(20) NOT NULL = '';\n");
  assert.deepEqual(declarations(sql).map(row => row.param), params);
});

const prefix = '-- início 📋\r\n  ';
const first = "declare variable \"x\"\"y\" varchar(20) = 'd''água; --';";
const gap = ' -- observação\r\n\t';
const second = 'DECLARE /* nota interna */ V_B INTEGER;';
const suffix = '\r\n-- fim';
const source = prefix + first + gap + second + suffix;

test('offsets originais preservam CRLF, aspas, literais e comentários ao alterar só uma declaração', () => {
  const { snapshot, rows } = fixture(source);
  assert.deepEqual(snapshot.locals.map(r => [source.slice(r.start, r.end), r.hasComments]),
    [[first, false], [second, true]]);
  assert.equal(rows[0].param.defaultValue, "'d''água; --'");
  assert.equal(renderLocals(snapshot, updateLocals(rows, rows.map(r => ({...r.param})))), source);

  const renamed = {name:'V_NOME', type:'VARCHAR(20) CHARACTER SET "WIN1252" COLLATE "WIN_PTBR"',
    notNull:true, defaultValue:"''"};
  const changed = updateLocals(rows, [renamed, rows[1].param]);
  const replacement = "DECLARE VARIABLE V_NOME VARCHAR(20) CHARACTER SET WIN1252 NOT NULL COLLATE WIN_PTBR = '';";
  assert.equal(renderLocals(snapshot, changed), prefix + replacement + gap + second + suffix);
  const removed = updateLocals(changed, [changed[1].param]);
  assert.equal(removed[0].origin, snapshot.locals[1]);
  assert.equal(renderLocals(snapshot, removed), prefix + gap + second + suffix);
});

test('comentário interno impede editar ou remover a declaração, sem impedir novas variáveis', () => {
  const { snapshot, rows } = fixture(source);
  const [a, b] = rows.map(r => r.param);
  for (const next of [[a], [a, {...b, name:'V_NOVO'}]]) {
    assert.throws(() => renderLocals(snapshot, updateLocals(rows, next)), /comentário interno/);
  }
  const added = updateLocals(rows, [a, b, {...b, name:'V_NOVO'}]);
  assert.equal(renderLocals(snapshot, added), source + '\r\nDECLARE VARIABLE V_NOVO INTEGER;\r\n');
  assert.equal(renderLocals(snapshot, updateLocals(added, [a, b])), source);
});
