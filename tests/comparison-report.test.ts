import assert from 'node:assert/strict';
import test from 'node:test';
import { changedColumns, comparisonReport } from '../src/lib/comparison-report';
import type { ComparisonItem, FirebirdComparison } from '../src/lib/firebird-compare';

const base: FirebirdComparison = {
  items:[
    { kind:'table', name:'VENDAS', presence:'both' },
    { kind:'function', name:'CÁLCULO', presence:'first' },
    { kind:'index', name:'IX_ITEM', presence:'second' },
  ],
  table:'VENDAS',
  columns:[
    { kind:'column', name:'MESMA', presence:'both', typeFirst:'INTEGER', typeSecond:'INTEGER' },
    { kind:'column', name:'VALOR', presence:'both', typeFirst:'NUMERIC(18, 2)', typeSecond:'NUMERIC(18, 3)' },
    { kind:'column', name:'TEXTO', presence:'first', typeFirst:'BLOB SUB_TYPE TEXT' },
    { kind:'column', name:'ÍTEM', presence:'second', typeSecond:'VARCHAR(60)' },
  ],
  partial:false, incompleteKinds:[],
};

test('relatório respeita os lados, os acentos e apenas diferenças de coluna, sem alterar o resultado', () => {
  const original = structuredClone(base);
  assert.deepEqual(changedColumns([...base.columns, ...base.items]), base.columns.slice(1));
  const text = comparisonReport('Comércio', 'Laboratório', base, base.items, false, false);
  assert.equal(Buffer.from(text, 'utf8').toString('utf8'), text);
  assert.match(text, /^Comparação de estrutura\r\nPrimeiro banco: Comércio\r\nSegundo banco: Laboratório\r\n/);
  assert.match(text, /Filtros do inventário: nenhum/);
  assert.doesNotMatch(text.replaceAll('\r\n', ''), /[\r\n]/);
  assert.ok(text.endsWith('\r\n'));
  assert.ok(text.includes('Tabela | VENDAS | Em ambos'));
  assert.ok(text.includes('Função | CÁLCULO | Só no primeiro'));
  assert.ok(text.includes('Índice | IX_ITEM | Só no segundo'));
  assert.ok(text.includes('VALOR | NUMERIC(18, 2) | NUMERIC(18, 3) | Em ambos'));
  assert.ok(text.includes('TEXTO | BLOB SUB_TYPE TEXT | — | Só no primeiro'));
  assert.ok(text.includes('ÍTEM | — | VARCHAR(60) | Só no segundo'));
  assert.doesNotMatch(text, /MESMA|Comparação parcial/);
  assert.deepEqual(base, original);

  const inverted: FirebirdComparison = {
    ...base, items:[{ kind:'index', name:'IX_ITEM', presence:'first' }],
    columns:[{ kind:'column', name:'VALOR', presence:'both', typeFirst:'NUMERIC(18, 3)', typeSecond:'NUMERIC(18, 2)' }],
  };
  const swapped = comparisonReport('Laboratório', 'Comércio', inverted, inverted.items, true, false);
  assert.ok(swapped.includes('Primeiro banco: Laboratório\r\nSegundo banco: Comércio'));
  assert.ok(swapped.includes('Índice | IX_ITEM | Só no primeiro'));
  assert.ok(swapped.includes('VALOR | NUMERIC(18, 3) | NUMERIC(18, 2) | Em ambos'));
});

test('usa todo o inventário filtrado, além da página de 200, e indica os limites parciais por categoria', () => {
  const filtered = Array.from({ length:231 }, (_, i): ComparisonItem => ({ kind:'trigger', name:'TR_'+i, presence:'second' }));
  const partial: FirebirdComparison = { ...base, partial:true, incompleteKinds:['table','index'] };
  const text = comparisonReport('A', 'B', partial, filtered, true, true);
  assert.match(text, /Filtros do inventário: Só diferenças · Busca por nome ou tipo ativa/);
  assert.match(text, /Comparação parcial \(Tabelas, Índices\).*Ausências incertas/);
  assert.match(text, /1\.000 objetos por categoria.*4\.096 colunas por tabela/);
  assert.match(text, /Inventário de objetos \(231\)/);
  assert.equal(text.split('\r\n').filter(line => line.startsWith('Trigger | ')).length, 231);
  assert.ok(text.includes('Trigger | TR_230 | Só no segundo'));
  assert.ok(text.includes('Tabela em comum: VENDAS'));
  assert.doesNotMatch(text, /Tabela \| VENDAS|CÁLCULO|IX_ITEM/);
});

test('o relatório não infere identidade nem inclui colunas antigas sem tabela selecionada', () => {
  const empty = comparisonReport('A', 'B', { ...base, table:undefined }, [], false, true);
  assert.ok(empty.includes('Nenhum objeto listado para os filtros atuais.'));
  assert.ok(empty.includes('Nenhuma tabela em comum selecionada.'));
  assert.doesNotMatch(empty, /VENDAS|VALOR|TEXTO|Só diferenças/);
  const equal = comparisonReport('A', 'B', { ...base, columns:[base.columns[0]] }, [], true, false);
  assert.ok(equal.includes('Nenhuma diferença de nome ou tipo nas colunas listadas.'));
  assert.doesNotMatch(equal, /MESMA|idêntic|iguais|Busca por nome/i);
});

test('campos externos, nomes sensíveis, SQL, segredos e quebra de linha não escapam para o texto', () => {
  for (const hidden of [
    'C:\\dados\\sigiloso.fdb', '/mnt/bases/sigiloso', '\\\\servidor\\sigiloso', 'sigiloso.db:3050',
    'sigiloso:3050', 'jdbc:firebirdsql://sigiloso', 'alias@sigiloso.test', 'sigiloso.fdb', 'user=sigiloso',
    'password sigiloso', 'SELECT * FROM sigiloso', 'https://sigiloso', 'sigiloso | senha=segredo',
  ]) {
    const unsafe = { kind:'table', name:hidden, presence:'first', sql:'SQL_PRIVADO', rows:['LINHA_PRIVADA'] } as const;
    const input = { ...base, table:hidden, items:[unsafe], host:'HOST_PRIVADO', term:'BUSCA_PRIVADA',
      columns:[{ kind:'column' as const, name:hidden, presence:'first' as const,
        typeFirst:'INTEGER DEFAULT SQL_PRIVADO', typeSecond:'SEGREDO_PRIVADO' }] };
    const text = comparisonReport(hidden, hidden, input, input.items, false, true);
    assert.doesNotMatch(text, /sigiloso|segredo|privad[oa]/i);
    assert.ok(text.includes('Primeiro banco: [nome omitido]'));
    assert.ok(text.includes('Segundo banco: [nome omitido]'));
    assert.ok(text.includes('[nome omitido] | [tipo omitido] | — | Só no primeiro'));
  }
  const text = comparisonReport('Um\r\nOutro', 'Dois\u2028Três', base,
    [{ kind:'table', name:'A|\tB\u2029C\u0000D\u202e', presence:'both' }], false, false);
  assert.ok(text.includes('Primeiro banco: Um Outro\r\nSegundo banco: Dois Três'));
  assert.ok(text.includes('Tabela | A¦ B C D  | Em ambos'));
  assert.doesNotMatch(text, /[\u2028\u2029\u202e\u0000\t]/);
});
