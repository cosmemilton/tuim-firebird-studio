import assert from 'node:assert/strict';
import test from 'node:test';
import { parseFirebirdPlan, type PlanNode } from '../src/lib/firebird-plan';

// Shapes captured from the disposable Firebird 3 fixture.
const lookup = `
Select Expression
    -> First N Records
        -> Filter
            -> Table "CLIENTES" Access By ID
                -> Bitmap
                    -> Index "RDB$PRIMARY1" Unique Scan`;
const sorted = `
Select Expression
    -> First N Records
        -> Sort (record length: 646, key length: 332)
            -> Table "CLIENTES" Full Scan`;
const joined = `
Select Expression
    -> Nested Loop Join (inner)
        -> Table "CLIENTES" as "C" Full Scan
        -> Filter
            -> Table "PEDIDOS" as "P" Access By ID
                -> Bitmap
                    -> Index "RDB$FOREIGN3" Range Scan (full match)`;

function path(nodes: PlanNode[]) {
  const chain: PlanNode[] = [];
  while (nodes.length) {
    assert.equal(nodes.length, 1);
    chain.push(nodes[0]);
    nodes = nodes[0].children;
  }
  return chain;
}

test('o plano por chave mantém os seis níveis sem inferir estatísticas', () => {
  const nodes = path(parseFirebirdPlan(lookup));
  assert.deepEqual(nodes.map(item => item.label), [
    'Consulta','Limite de linhas','Filtro','Acesso por ID','Mapa de bits','Busca única por índice',
  ]);
  assert.deepEqual(nodes.map(item => item.kind), ['other','other','other','other','other','index']);
  assert.deepEqual(nodes.map(item => item.detail), lookup.trim().split('\n').map(line => line.trim().replace(/^-> /, '')));
  assert.deepEqual(Object.keys(nodes[5]).sort(), ['children','detail','id','kind','label']);
  assert.equal(new Set(nodes.map(item => item.id)).size, nodes.length);
  assert.deepEqual(parseFirebirdPlan(lookup.replaceAll('\n','\r\n')), parseFirebirdPlan(lookup));
});

test('a ordenação conserva a descrição original e a varredura de tabela como filha', () => {
  const nodes = path(parseFirebirdPlan(sorted));
  assert.equal(nodes[2].kind, 'sort');
  assert.equal(nodes[2].label, 'Ordenação');
  assert.equal(nodes[2].detail, 'Sort (record length: 646, key length: 332)');
  assert.equal(nodes[3].kind, 'scan');
  assert.equal(nodes[3].detail, 'Table "CLIENTES" Full Scan');
  assert.equal(nodes[3].label, 'Varredura completa');
});

test('o recuo mantém os ramos da junção separados com os aliases, o filtro e o índice', () => {
  const roots = parseFirebirdPlan(joined);
  const join = roots[0].children[0];
  assert.equal(join.kind, 'join');
  assert.equal(join.children.length, 2);
  assert.equal(join.children[0].detail, 'Table "CLIENTES" as "C" Full Scan');
  assert.equal(join.children[0].children.length, 0);
  const filtered = path([join.children[1]]);
  assert.equal(filtered[0].label, 'Filtro');
  assert.equal(filtered[1].detail, 'Table "PEDIDOS" as "P" Access By ID');
  assert.equal(filtered[3].kind, 'index');
  assert.equal(filtered[3].detail, 'Index "RDB$FOREIGN3" Range Scan (full match)');
});

test('aceita várias raízes, subconsulta, operadores novos e nomes entre aspas com palavras reservadas', () => {
  const roots = parseFirebirdPlan(lookup.replace('Select Expression', 'Sub-query (invariant)') + '\n' + sorted);
  assert.equal(roots.length, 2);
  assert.equal(roots[0].label, 'Subconsulta');
  assert.equal(roots[1].label, 'Consulta');
  assert.notEqual(roots[0].id, roots[1].id);
  const text = 'Table "Índice ""Full Scan"" -> teste" as "Join" Access By ID';
  const blocks = parseFirebirdPlan('  -> Filter\n    -> ' + text + '\n  -> Future Operator\n    -> Index "Busca" Full Scan');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].children[0].detail, text);
  assert.equal(blocks[0].children[0].kind, 'other');
  assert.equal(blocks[1].label, 'Operação');
  assert.equal(blocks[1].children[0].kind, 'index');
  assert.equal(parseFirebirdPlan('Select Expression\n\t-> Filter\n\t\t-> Table "T" Full Scan').length, 1);
});

test('retorna a lista vazia para plano clássico ou estrutura não confiável, sem árvore parcial', () => {
  for (const invalid of [
    '', '\n  ', 'PLAN (CLIENTES NATURAL)', 'PLAN (CLIENTES INDEX (PK_CLIENTES))',
    'Select Expression', 'Select Expression\n-> Filter', 'Select Expression\n    Table "T" Full Scan',
    '->', '-> ???', '-> Filter\n  -> PLAN (T NATURAL)', '-> Filter\n  -> Table "X Full Scan',
    '-> Filter\n  -> Bitmap\n     -> Index "IX" Full Scan', '-> Filter\n  -> Bitmap\n      -> Index "IX" Full Scan',
    '-> Filter\n  -> Sort\n\t-> Table "T" Full Scan', '-> Filter\n  -> Bitmap -> Table "T" Full Scan',
    lookup + '\n  erro', lookup + '\nSelect Expression', lookup + '\0', lookup + '\ud800',
  ]) assert.deepEqual(parseFirebirdPlan(invalid), [], invalid);
});

test('limita tamanho, profundidade e número de nós sem truncar silenciosamente a árvore', () => {
  const levels = (n: number) => Array.from({ length:n }, (_, i) => '  '.repeat(i) + '-> Filter').join('\n');
  assert.equal(path(parseFirebirdPlan(levels(32))).length, 32);
  assert.deepEqual(parseFirebirdPlan(levels(33)), []);
  assert.equal(parseFirebirdPlan('-> Filter\n'.repeat(512)).length, 512);
  assert.deepEqual(parseFirebirdPlan('-> Filter\n'.repeat(513)), []);
  assert.deepEqual(parseFirebirdPlan(lookup + ' '.repeat(64 * 1024)), []);
});
