import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { firebirdCategories, type FirebirdCatalog, type FirebirdObjectDetail } from '../src/lib/firebird-catalog';
import type { CatalogKind, CompareSource } from '../src/lib/firebird-compare';
import { AppError } from '../src/lib/action-result';
import { compareFirebirdStructure } from '../src/server/firebird-compare';

const headers = new Headers();
const first: CompareSource = { id:randomUUID(), revision:1, temporary:{ username:'A', password:randomUUID() } };
const second: CompareSource = { id:randomUUID(), revision:4, temporary:{ username:'B', password:randomUUID() } };
type Readers = NonNullable<Parameters<typeof compareFirebirdStructure>[4]>;

function catalog(groups: Partial<Record<CatalogKind, string[]>>, partial?: CatalogKind): FirebirdCatalog {
  return {
    metadata:{ version:'3.0', charset:'UTF8', pages:1, pageSize:4096, allocatedBytes:4096, ods:'12', dialect:3 },
    groups:(Object.keys(firebirdCategories) as CatalogKind[]).map(kind => {
      const names = groups[kind] ?? [];
      return { kind, names, count:names.length + (partial === kind ? 1 : 0) };
    }),
  };
}

function detail(name: string, rows: string[][], truncated = false): FirebirdObjectDetail {
  return { name, kind:'table', sections:[
    { key:'ddl', label:'DDL', source:'C:/privado/cadastro.fdb' },
    { key:'columns', label:'Colunas', grid:{ columns:['Nome','Tipo','Padrão'], rows, truncated } },
  ] };
}

function readers(a: FirebirdCatalog, b: FirebirdCatalog): Readers {
  return {
    async checkFirebirdResultAccess() { return null; },
    async readCatalog(_, id, revision, temporary) {
      const expected = id === first.id ? first : second;
      assert.deepEqual({ id, revision, temporary }, expected);
      return id === first.id ? a : b;
    },
    async readObject() { assert.fail('Não deve abrir objeto nesta comparação'); },
  };
}

test('compara por tipo e nome exato, mantendo tipos de coluna e separando as credenciais', async () => {
  const table = 'Cadastro d’Água';
  const a = catalog({ table:[table,'CLIENTES'], function:['F'], view:['Outra'] });
  const b = catalog({ table:[table,'Clientes'], procedure:['F'], view:['Outra'] });
  const io = readers(a, b);
  const result = await compareFirebirdStructure(headers, first, second, undefined, io);
  assert.deepEqual(result, {
    items:[
      { kind:'table', name:'CLIENTES', presence:'first' },
      { kind:'table', name:table, presence:'both' },
      { kind:'table', name:'Clientes', presence:'second' },
      { kind:'view', name:'Outra', presence:'both' },
      { kind:'procedure', name:'F', presence:'second' },
      { kind:'function', name:'F', presence:'first' },
    ], columns:[], partial:false, incompleteKinds:[],
  });
  io.readObject = async (_, id, revision, object, temporary) => {
    assert.deepEqual(object, { kind:'table', name:table });
    assert.deepEqual({ id, revision, temporary }, id === first.id ? first : second);
    return id === first.id
      ? detail(table, [['ID','INTEGER'], ['NOME','VARCHAR(50)',"DEFAULT 'oculto'"], ['VALOR','NUMERIC(18, 2)']])
      : detail(table, [['VALOR','NUMERIC(18, 3)'], ['ID','INTEGER'], ['TEXTO','BLOB SUB_TYPE TEXT']]);
  };
  const compared = await compareFirebirdStructure(headers, first, second, table, io);
  assert.deepEqual(compared, { ...result, table, columns:[
    { kind:'column', name:'ID', presence:'both', typeFirst:'INTEGER', typeSecond:'INTEGER' },
    { kind:'column', name:'NOME', presence:'first', typeFirst:'VARCHAR(50)' },
    { kind:'column', name:'TEXTO', presence:'second', typeSecond:'BLOB SUB_TYPE TEXT' },
    { kind:'column', name:'VALOR', presence:'both', typeFirst:'NUMERIC(18, 2)', typeSecond:'NUMERIC(18, 3)' },
  ] });
});

test('catálogos e colunas parciais não provam ausências, inclusive quando uma categoria não veio', async () => {
  const a = catalog({ table:['T','X'], view:['V'] }, 'table');
  const b = catalog({ table:['T','Y'], view:['W'], domain:['D'] }, 'view');
  a.groups = a.groups.filter(group => group.kind !== 'domain');
  const io = readers(a, b);
  io.readObject = async (_, id) => id === first.id
    ? detail('T', [['A','INTEGER'],['B','INTEGER']])
    : detail('T', [['B','INTEGER'],['C','INTEGER']], true);
  const result = await compareFirebirdStructure(headers, first, second, 'T', io);
  assert.equal(result.partial, true);
  assert.deepEqual(result.incompleteKinds, ['table','view','domain']);
  assert.deepEqual(result.items, [
    { kind:'table', name:'T', presence:'both' }, { kind:'table', name:'X', presence:'first' },
    { kind:'view', name:'W', presence:'second' },
  ]);
  assert.deepEqual(result.columns, [
    { kind:'column', name:'B', presence:'both', typeFirst:'INTEGER', typeSecond:'INTEGER' },
    { kind:'column', name:'C', presence:'second', typeSecond:'INTEGER' },
  ]);
  await assert.rejects(compareFirebirdStructure(headers, first, second, 'Y', io), { code:'VALIDATION' });
});

test('rejeita origem inválida ou repetida, nome arbitrário, view e tabela já removida do catálogo', async () => {
  const io = readers(catalog({ table:['T'], view:['V'] }), catalog({ view:['T','V'] }));
  for (const other of [first, { ...second, id:'X' }, { ...second, revision:0 }, { ...second, host:'externo' }]) {
    await assert.rejects(compareFirebirdStructure(headers, first, other, undefined, io), { code:'VALIDATION' });
  }
  for (const table of ['T','V','t','', '   ', 'T\0X', 'T'.repeat(64), '\ud800']) {
    await assert.rejects(compareFirebirdStructure(headers, first, second, table, io), { code:'VALIDATION' });
  }
});

test('não entrega resultados de tabela excluída durante a leitura ou de colunas inconsistentes', async () => {
  const db = catalog({ table:['T'] });
  const io = readers(db, db);
  for (const invalid of [
    detail('OUTRA', [['X','INTEGER']]), detail('T', []), detail('T', [['X','INTEGER'],['X','INTEGER']]),
    detail('T', [['X','']]), detail('T', Array.from({ length:4097 }, (_, i) => ['N'+i,'INTEGER'])),
  ]) {
    io.readObject = async () => invalid;
    await assert.rejects(compareFirebirdStructure(headers, first, second, 'T', io), { code:'VALIDATION' });
  }
  io.readObject = async () => { throw new AppError('CONNECTION_FAILED', 'O objeto já não está disponível.'); };
  await assert.rejects(compareFirebirdStructure(headers, first, second, 'T', io), { code:'CONNECTION_FAILED' });
});

test('valida as duas permissões antes da consulta e novamente após a leitura da outra conexão', async () => {
  const db = catalog({ table:['T'] });
  for (const denied of [first, second]) {
    const io = readers(db, db);
    let reads = 0;
    io.readCatalog = async () => { reads++; return db; };
    io.checkFirebirdResultAccess = async (_, id) => {
      if (id === denied.id) throw new AppError('MFA_REQUIRED', 'Confirme a sessão.');
      return null;
    };
    await assert.rejects(compareFirebirdStructure(headers, first, second, undefined, io), { code:'MFA_REQUIRED' });
    assert.equal(reads, 0);
    io.checkFirebirdResultAccess = async (_, id, revision) => {
      if (id === denied.id && reads === 2) {
        assert.equal(revision, denied.revision);
        throw new AppError('CONFLICT', 'O registro mudou.');
      }
      return null;
    };
    await assert.rejects(compareFirebirdStructure(headers, first, second, undefined, io), { code:'CONFLICT' });
    assert.equal(reads, 2);
  }
});
