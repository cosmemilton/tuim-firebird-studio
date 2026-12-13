import assert from 'node:assert/strict';
import { resolve, dirname, basename } from 'node:path';
import { require as tsRequire } from 'tsx/cjs/api';

const { runFirebirdWorker } = tsRequire('../../src/server/firebird-probe.ts', import.meta.url);

// Internal entry point of the disposable Windows lab. Never use a registered
// console connection or a caller-provided alias outside this fixture.
export async function checkNativeSchema(options) {
  assert.ok(options.host === '127.0.0.1' && ['console_lab', 'console_probe'].includes(options.database));
  assert.ok(options.username && options.username.toUpperCase() !== 'SYSDBA');
  const runtime = dirname(options.libraryPath);
  assert.ok(dirname(runtime) === resolve('.test-data') && /^fb3-fixture-/.test(basename(runtime)));
  const check = async request => {
    const result = await runFirebirdWorker(options, { mode:'schema', ...request });
    assert.ok(!result.issue, result.issue);
    return result;
  };
  const snapshot = table => check({task:'snapshot',table});
  const domain = name => check({task:'domain',name});
  const read = async (table, columns) => (await runFirebirdWorker(options, {
    mode:'rows', object:{kind:'table',name:table}, selection:{columns},
  })).rows;
  const insert = (table, values) => runFirebirdWorker(options, {
    mode:'mutation',table,change:{op:'insert', values},
  }, () => {});
  const draftFor = (...changes) => ({kind:'table',changes});
  const edit = (name, changes) => ({original:name,name,...changes});
  function request(state, draft) {
    return {table:state.table ?? state.name, base:state.hash, draft};
  }
  async function propose(state, draft) {
    const data = request(state, draft);
    const review = await check({task:'review',...data});
    assert.ok(review.statements.length && review.target === data.table && review.hash);
    return { review, payload:{mode:'mutation',schema:true,...data,reviewHash:review.hash} };
  }
  async function rejectReview(state, draft, pattern) {
    const result = await runFirebirdWorker(options, {mode:'schema',task:'review',...request(state,draft)});
    assert.match(result.issue, pattern);
    assert.equal(result.statements, undefined);
  }
  async function apply(plan) {
    let checked = false;
    const result = await runFirebirdWorker(options, plan.payload, () => { checked = true; });
    assert.equal(checked, true);
    assert.equal(result.affected, plan.review.statements.length);
  }
  async function rejectStale(plan) {
    let commitAttempted = false;
    await assert.rejects(runFirebirdWorker(options, plan.payload, () => { commitAttempted = true; }),
      error => ['STALE_ROW','VALIDATION','CONFLICT'].includes(error.code));
    assert.equal(commitAttempted, false);
  }
  const items = 'ITENS', target = 'TESTE_EDICAO', shared = 'DM_TEXTO';
  const initial = await snapshot(items);
  assert.equal(initial.major, 3);
  assert.deepEqual(initial.fields.map(f => f.name), ['COD','NOME','PRECO','APELIDO']);
  assert.deepEqual(await read(items, ['COD','NOME','PRECO']), [['10',null,null]]);
  const base = await snapshot(target);
  assert.ok(!('user' in base || 'role' in base));
  const positions = await propose(base,{...draftFor(),order:['NOME','ID']});
  assert.ok(positions.review.impact.length, 'A posição da chave também muda');
  assert.ok(options.role);
  await assert.rejects(runFirebirdWorker({...options,role:undefined}, positions.payload,
    () => assert.fail('Confirmação indevida com outra role')), error=>error.code==='STALE_ROW'||error.code==='CONFLICT'||error.code==='VALIDATION');
  assert.equal((await snapshot(target)).hash,base.hash);
  console.log('Reordenação inclui dependência da chave. Troca de role invalida a revisão.');
  assert.deepEqual(await read(target, ['ID']), []);
  assert.ok(base.fields.find(f => f.name === 'ID').primary);
  await rejectReview(base, draftFor(edit('ID',{required:false})), /primária/i);
  await rejectReview(initial, draftFor(edit('NOME',{required:true})), /NULL/i);
  await rejectReview(initial, draftFor(edit('PRECO',{type:{type:'NUMERIC',precision:12,scale:2}})), /.+/);
  await rejectReview(initial, draftFor(edit('NOME',{type:{type:'VARCHAR',length:12}})), /.+/);
  await rejectReview(initial, draftFor(edit('COD',{auto:{mode:'identity'}})), /identidade/i);
  console.log('Recusados NOT NULL com nulos, PK anulável, perda de escala, truncamento e conversão em identidade.');

  const reorder = await propose(initial, {
    ...draftFor(edit('NOME',{type:{type:'VARCHAR',length:24}})),order:['NOME','COD','PRECO','APELIDO'],
  });
  assert.ok(reorder.review.statements.some(s => s.endsWith(' POSITION 1')));
  await rejectStale({...reorder,payload:{...reorder.payload,reviewHash:'0'.repeat(64)}});
  let denied = false;
  await assert.rejects(runFirebirdWorker(options, reorder.payload, () => {
    denied = true;
    throw new Error('Revogação simulada');
  }), {code:'FORBIDDEN'});
  assert.equal(denied,true);
  assert.deepEqual((await snapshot(items)).fields,initial.fields);
  await apply(reorder);
  const moved = await snapshot(items);
  assert.deepEqual(moved.fields.map(f => f.name), ['NOME','COD','PRECO','APELIDO']);
  assert.equal(moved.fields[0].type,'VARCHAR(24)');
  await rejectStale(reorder);
  console.log('POSITION e ampliação aplicados. Revisão adulterada, revogação no commit e esquema antigo protegidos.');

  const sharedBefore = await domain(shared);
  const affected = sharedBefore.impact.filter(entry => entry.type === 'Coluna da tabela');
  assert.equal(affected.length,2401);
  for (const expected of ['ITENS.APELIDO','ITEM_01.CAMPO_001','ITEM_24.CAMPO_100']) {
    assert.ok(affected.some(entry => entry.object === expected), expected);
  }
  const changeDomain = await propose(sharedBefore, {
    kind:'domain',name:shared,create:false,default:{mode:'set',value:'comum'},
  });
  assert.deepEqual(changeDomain.review.impact, sharedBefore.impact);
  await apply(changeDomain);
  const afterDomain = await snapshot(items);
  const alias = afterDomain.fields.find(f => f.name === 'APELIDO');
  assert.equal(alias.localDefault, "'local'");
  assert.equal(alias.domainDefault, "'comum'");
  const drop = await propose(afterDomain,draftFor(edit('APELIDO',{default:{mode:'drop'}})));
  assert.ok(drop.review.changes.some(c => c.after.includes('comum') && c.after.includes('herdado')));
  await apply(drop);
  assert.equal((await snapshot(items)).fields.find(f => f.name === 'APELIDO').localDefault,null);
  const newName = 'DM_EDITOR';
  await apply(await propose({name:newName,hash:''},{
    kind:'domain',name:newName,create:true,type:{type:'VARCHAR',length:32},
  }));
  const link = await propose(await snapshot(items),draftFor(edit('NOME',{type:{domain:newName}})));
  await apply(link);
  assert.equal((await snapshot(items)).fields.find(f => f.name === 'NOME').domain,newName);
  assert.ok((await domain(newName)).impact.some(entry => entry.object === 'ITENS.NOME'));
  const editShared = change => ({kind:'domain',name:newName,create:false,...change});
  await rejectReview(await domain(newName),editShared({required:true}), /NULL em ITENS.NOME/i);
  await apply(await propose(await domain(newName),editShared({type:{type:'VARCHAR',length:33}})));
  assert.equal((await snapshot(items)).fields.find(f=>f.name==='NOME').type,'VARCHAR(33)');
  const detach = await propose(await snapshot(items),draftFor(edit('NOME',{type:{type:'VARCHAR',length:34}})));
  await apply(detach);
  assert.equal((await snapshot(items)).fields.find(f => f.name === 'NOME').domain,null);
  assert.equal((await domain(newName)).impact.length,0);
  for (const required of [true,false]) {
    await apply(await propose(await domain(newName),editShared({required})));
    assert.equal((await domain(newName)).required,required);
  }
  console.log('Tipo compartilhado propagado. Nulos impediram NOT NULL antes de desvincular, domínio alterado depois.');
  console.log('Domínio compartilhado com 2.401 campos, padrão herdado, criação e vínculo de outro domínio verificados.');

  const seq = {mode:'sequence',sequence:'SEQ_COD',trigger:'BI_ITENS_COD'};
  const now = await snapshot(items);
  await rejectReview(now,draftFor(edit('COD',{auto:{...seq, reuse:true,sequence:'SEQ_LIVRE'}})), /maior ID/i);
  const generate = await propose(now,draftFor(edit('COD',{auto:seq})));
  assert.ok(generate.review.statements.includes('CREATE SEQUENCE "SEQ_COD" START WITH 10'));
  assert.ok(generate.review.statements.some(s => s.includes('NEW."COD" IS NULL')));
  // Keep a competing transaction open until the protected reservation is attempted.
  let conflict, attempted = false;
  await assert.rejects(runFirebirdWorker(options, {
    mode:'mutation',table:items,change:{op:'insert',values:{COD:'11',NOME:'pendente'}},
  }, async () => {
    try { await runFirebirdWorker(options, generate.payload, () => {attempted=true; throw new Error('Bloquear');}); }
    catch(error) {conflict=error.code;}
    throw new Error('Desfazer inserção da fixture');
  }),{code:'FORBIDDEN'});
  assert.equal(attempted,false);
  assert.equal(conflict,'STALE_ROW');
  console.log('Reserva recusada durante inserção concorrente sem commit. Inserção desfeita.');
  await apply(generate);
  await insert(items,{NOME:'gerado'});
  await insert(items,{COD:'82',NOME:'manual'});
  await insert(items,{NOME:'outro'});
  const rows = await read(items,['COD','NOME','APELIDO']);
  assert.deepEqual(rows.find(row => row[1] === 'gerado'),['11','gerado','comum']);
  assert.deepEqual(rows.find(row => row[1] === 'manual'),['82','manual','comum']);
  assert.deepEqual(rows.find(row => row[1] === 'outro'),['12','outro','comum']);
  await rejectReview(await snapshot(items),draftFor(edit('COD',{
    auto:{...seq,sequence:'SEQ_OUTRA',trigger:'BI_OUTRO'},
  })), /trigger/i);
  console.log('Sequência criada com primeiro ID 11. Trigger preservou o ID explícito e não consumiu outro valor. Conflito recusado.');

  const mandatory = await propose(base,draftFor(edit('NOME',{required:true,default:{mode:'set',value:'nome'}})));
  await apply(mandatory);
  const required = await snapshot(target);
  assert.equal(required.fields.find(f => f.name === 'NOME').required,true);
  const native = await propose(required,draftFor({
    name:'INTERNO',type:{type:'BIGINT'},auto:{mode:'identity',next:'42'},
  }));
  assert.ok(native.review.statements.some(s => s.includes('GENERATED BY DEFAULT AS IDENTITY (START WITH 41)')));
  await apply(native);
  const ready = await snapshot(target);
  assert.ok(ready.fields.find(f => f.name === 'INTERNO').identity);
  const existing = draftFor(edit('ID',{auto:{...seq,reuse:true,sequence:'SEQ_LIVRE',trigger:'BI_TESTE_ID'}}));
  const first = await propose(ready,existing);
  const second = await propose(ready,existing);
  assert.equal(first.review.hash,second.review.hash);
  assert.equal(first.review.statements.length,1);
  assert.match(first.review.statements[0],/^CREATE TRIGGER/);
  await apply(first);
  await insert(target,{});
  // The console's row writer deliberately disallows assigning any identity
  // column. Only ID (generated by trigger) can be supplied manually here.
  await insert(target,{ID:'79'});
  await insert(target,{});
  const generated = await read(target,['ID','INTERNO','NOME']);
  assert.deepEqual(generated.sort((a,b) => Number(a[0])-Number(b[0])),[['1','42','nome'],['2','44','nome'],['79','43','nome']]);
  console.log('Identidade BY DEFAULT iniciou em 42, reutilização sem avanço da sequência, padrão local e NOT NULL confirmados.');
}
