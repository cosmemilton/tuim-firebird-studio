import assert from 'node:assert/strict';
import test from 'node:test';
import type { AutoEdit, SchemaField } from '../src/lib/firebird-schema';

type Query = (sql: string, params: unknown[], limit: number) => Promise<{rows: unknown[][]; truncated: boolean}>;
type AutoPlan = { statements: string[]; identityClause?: string; warnings: string[]; summary: string;
  proof: { maximum: string | null; next: string; reused: {current:string; step:string} | null } };
const { planAuto } = require('../scripts/firebird-catalog-auto.cjs') as {
  planAuto: (args:{ query: Query; table: string; major: number; isNew: boolean;
    field: Partial<SchemaField>; auto: AutoEdit }) => Promise<AutoPlan>;
};

const create: AutoEdit = { mode:'sequence', sequence:'GEN_ITENS', trigger:'BI_ITENS' };
const reuse: AutoEdit = { ...create, reuse:true };
const identity: AutoEdit = { mode:'identity' };

type Fixture = {
  major?: number; isNew?: boolean; table?: string; field?: Partial<SchemaField>;
  maximum?: unknown; current?: string; step?: number; refs?: number;
  exists?: boolean; system?: number; conflict?: boolean; existingTrigger?: boolean; populated?: boolean;
};

function fixture(f: Fixture = {}) {
  const sqlRead: string[] = [];
  const table = f.table ?? 'ITENS';
  const field = { name:'ID', type:'BIGINT', primary:true, ...f.field };
  async function run(auto: AutoEdit = create) {
    const query: Query = async (sql, params, limit) => {
      sqlRead.push(sql);
      assert.match(sql, /^SELECT /);
      assert.equal(limit, 1);
      const rows = (rows: unknown[][]) => ({ rows, truncated: false });
      if (sql.includes('RDB$TRIGGER_NAME = ?')) {
        assert.deepEqual(params, [auto.trigger]);
        return rows(f.existingTrigger ? [[1]] : []);
      }
      if (sql.includes('FROM RDB$TRIGGERS t')) {
        assert.deepEqual(params, [table, field.name]);
        assert.match(sql, /RDB\$TRIGGER_TYPE IN \(1, 17, 25, 113\)/);
        assert.match(sql, /RDB\$FIELD_NAME = \?/);
        return rows(f.conflict ? [[1]] : []);
      }
      if (sql.startsWith('SELECT FIRST 1 1 FROM "')) return rows(f.populated ? [[1]] : []);
      if (sql.includes('CAST(MAX(')) return rows([[f.maximum ?? null]]);
      if (sql.includes('FROM RDB$GENERATORS')) {
        assert.deepEqual(params, [auto.sequence]);
        assert.equal(sql.includes('RDB$GENERATOR_INCREMENT'), f.major !== 2);
        return rows(f.exists || f.current !== undefined ? [[4, f.system ?? 0, f.step ?? 1, String(f.refs ?? 0)]] : []);
      }
      if (sql.includes('GEN_ID(')) {
        assert.match(sql, /GEN_ID\("GEN_ITENS", 0\)/);
        return rows([[f.current]]);
      }
      assert.fail('Consulta inesperada na prévia');
    };
    return planAuto({query, table, field, auto, major:f.major ?? 3, isNew:f.isNew ?? false});
  }
  return { run, sqlRead };
}

test('sequência nova usa o primeiro número pretendido na sintaxe de cada versão sem consumir IDs na revisão', async () => {
  for (const major of [2,3,4,5]) {
    const { run, sqlRead } = fixture({ major, maximum:'9007199254740993' });
    const result = await run();
    const [trigger] = result.statements.slice(-1);
    assert.match(trigger, /ACTIVE BEFORE INSERT POSITION 0/);
    assert.match(trigger, /IF \(NEW\."ID" IS NULL\) THEN NEW\."ID" = NEXT VALUE FOR "GEN_ITENS";/);
    assert.doesNotMatch(trigger, /SET TERM|;$/);
    assert.equal(result.proof.next, '9007199254740994');
    assert.match(result.summary, /9007199254740994/);
    assert.deepEqual(result.statements.slice(0,-1), major === 2
      ? ['CREATE SEQUENCE "GEN_ITENS"', 'ALTER SEQUENCE "GEN_ITENS" RESTART WITH 9007199254740993']
      : ['CREATE SEQUENCE "GEN_ITENS" START WITH ' + (major === 3 ? '9007199254740993' : '9007199254740994')]);
    assert.doesNotMatch(sqlRead.join(' '), /GEN_ID|NEXT VALUE FOR/);
  }
  assert.equal((await fixture({major:2}).run()).statements.length, 2);
  assert.equal((await fixture({major:3}).run()).statements[0], 'CREATE SEQUENCE "GEN_ITENS" START WITH 0');
});

test('reutilização registra incremento, consumo concorrente e dependências sem ALTER nem atribuição ao gerador', async () => {
  const source = fixture({maximum:'21', current:'20', step:4, refs:12});
  const first = await source.run(reuse);
  assert.equal(first.proof.next,'24');
  assert.equal(first.proof.reused?.current,'20');
  assert.equal(first.statements.length,1);
  assert.match(first.statements[0], /^CREATE TRIGGER/);
  assert.match(first.warnings.join(' '), /12/);
  assert.deepEqual(first, await source.run(reuse));
  assert.equal(source.sqlRead.filter(sql => sql.includes('GEN_ID(')).length, 2);
  const consumed = await fixture({maximum:'21', current:'24', step:4, refs:12}).run(reuse);
  assert.notDeepEqual(first.proof, consumed.proof);
  const inserted = await fixture({maximum:'22', current:'20', step:4, refs:12}).run(reuse);
  assert.notDeepEqual(first.proof, inserted.proof);
  await assert.rejects(source.run({...reuse,next:'23'}), {schemaIssue:true});
  for (const options of [
    {}, {current:'2', maximum:'3'}, {current:'20', step:-1}, {current:'22', step:0},
    {current:'99',system:6}, {current:'9223372036854775807'},
  ]) await assert.rejects(fixture(options).run(reuse), {schemaIssue:true});
});

test('identidade nativa é BY DEFAULT em coluna nova compatível sem registros nem valor padrão', async () => {
  for (const major of [3,4,5]) {
    const plan = await fixture({ major, isNew:true }).run({ ...identity, next:'18' });
    assert.equal(plan.identityClause, 'GENERATED BY DEFAULT AS IDENTITY (START WITH ' + (major === 3 ? '17' : '18') + ')');
    assert.deepEqual(plan.statements, []);
  }
  for (const options of [
    {major:2}, {isNew:false}, {populated:true}, {field:{domain:'D_ID'}},
    {field:{localDefault:'DEFAULT 0'}}, {field:{domainDefault:'DEFAULT 1'}}, {field:{computed:true}},
    {field:{identity:true}}, {field:{type:'INT128'}}, {field:{type:'NUMERIC(19, 0)'}},
  ]) await assert.rejects(fixture({isNew:true,...options}).run(identity), {schemaIssue:true});
  await assert.rejects(fixture({isNew:true}).run({...identity,trigger:'BI_ID'}), {schemaIssue:true});
  const added = await fixture({isNew:true,populated:true,field:{required:false}}).run();
  assert.match(added.warnings.join(' '),/nula nas linhas existentes/);
  await assert.rejects(fixture({isNew:true,populated:true,field:{required:true}}).run(), {schemaIssue:true});
});

test('tipos e valores exatos, limites e colisões são bloqueados antes do DDL', async () => {
  const examples = [
    ['SMALLINT','32767'], ['INTEGER','2147483647'], ['BIGINT','9223372036854775807'],
    ['NUMERIC(12, 0)','999999999999'], ['DECIMAL(18,0)','999999999999999999'],
  ];
  for (const [type, next] of examples) {
    const allowed = await fixture({field:{type}}).run({...create,next});
    assert.equal(allowed.proof.next, next);
    await assert.rejects(fixture({maximum:next,field:{type}}).run(), {schemaIssue:true});
  }
  for (const type of ['NUMERIC(12,4)', 'VARCHAR(4)', 'DOUBLE PRECISION', 'NUMERIC(1, 1)']) {
    await assert.rejects(fixture({field:{type}}).run(), {schemaIssue:true});
  }
  for (const options of [{conflict:true},{existingTrigger:true},{exists:true},{major:6},{maximum:2 ** 54}]) {
    await assert.rejects(fixture(options).run(), {schemaIssue:true});
  }
  await assert.rejects(fixture({field:{domainDefault:'0'}}).run(), {schemaIssue:true});
  await assert.rejects(fixture({field:{localDefault:'0'}}).run(), {schemaIssue:true});
  await assert.rejects(fixture({maximum:'42'}).run({...create,next:'42'}), {schemaIssue:true});
});

test('a configuração só aceita inteiros e identificadores delimitados e recusa comandos externos', async () => {
  for (const next of ['1; DELETE FROM A', '1.5', '1e3', '0', '-1', ' 3 ', '90071992547409931234']) {
    await assert.rejects(fixture().run({...create,next}), {schemaIssue:true});
  }
  await assert.rejects(fixture().run({...create,sql:'SELECT 1'} as AutoEdit), {schemaIssue:true});
  for (const sequence of ['RDB$SEQUENCE', '', 'A\nB', 'X'.repeat(32), 'A\0B']) {
    await assert.rejects(fixture().run({...create,sequence}), {schemaIssue:true});
  }
  const { run, sqlRead } = fixture({ table:'T"Q',field:{name:'N"I'} });
  const { statements } = await run({...create,sequence:'S"Q',trigger:'T"R'});
  assert.ok(sqlRead.some(q => q.includes('MAX("N""I")') && q.endsWith('FROM "T""Q"')));
  assert.ok(statements[1].startsWith('CREATE TRIGGER "T""R" FOR "T""Q"'));
  assert.ok(statements[1].includes('NEW."N""I" = NEXT VALUE FOR "S""Q"'));
});
