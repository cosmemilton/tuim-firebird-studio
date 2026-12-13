import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { require as tsRequire } from 'tsx/cjs/api';

const { runFirebirdWorker } = tsRequire('../../src/server/firebird-probe.ts', import.meta.url);

// Independent of the editor's own serialization. Compare catalog descriptors
// across transactions, ignoring only Firebird-generated private domain names.
export const procedureCatalog = `
SET LIST ON;
COMMIT;
SET TRANSACTION READ ONLY;
SELECT TRIM(P.RDB$PROCEDURE_NAME) AS ROUTINE_NAME, P.RDB$PROCEDURE_ID AS OBJECT_ID,
       COALESCE(P.RDB$VALID_BLR,1) AS VALID_CODE, P.RDB$PROCEDURE_TYPE AS ROUTINE_KIND
FROM RDB$PROCEDURES P
WHERE P.RDB$PACKAGE_NAME IS NULL AND P.RDB$PROCEDURE_NAME IN ('P_EDITAR','P_USA_EDITAR','P_DOMINIO')
ORDER BY P.RDB$PROCEDURE_NAME;
SELECT COUNT(*) AS EXECUTE_GRANTS FROM RDB$USER_PRIVILEGES
WHERE RDB$RELATION_NAME='P_EDITAR' AND RDB$OBJECT_TYPE=5 AND RDB$PRIVILEGE='X' AND RDB$USER='CONSULTA';
SELECT COUNT(*) AS PROCEDURE_GRANTS FROM RDB$USER_PRIVILEGES
WHERE RDB$USER='P_EDITAR' AND RDB$USER_TYPE=5 AND RDB$PRIVILEGE='S' AND RDB$RELATION_NAME='TESTE_EDICAO';
SELECT RDB$PROCEDURE_ID AS MOVEMENT_ID FROM RDB$PROCEDURES
WHERE RDB$PACKAGE_NAME IS NULL AND RDB$PROCEDURE_NAME='SP_ATUALIZA_MOVIMENTO';
SELECT COUNT(*) AS MOVEMENT_EXECUTE FROM RDB$USER_PRIVILEGES
WHERE RDB$RELATION_NAME='SP_ATUALIZA_MOVIMENTO' AND RDB$OBJECT_TYPE=5 AND RDB$PRIVILEGE='X' AND RDB$USER='CONSULTA';
SELECT COUNT(*) AS MOVEMENT_SELECT FROM RDB$USER_PRIVILEGES
WHERE RDB$USER='SP_ATUALIZA_MOVIMENTO' AND RDB$USER_TYPE=5 AND RDB$PRIVILEGE='S' AND RDB$RELATION_NAME='TESTE_EDICAO';
SELECT TRIM(P.RDB$PROCEDURE_NAME) AS ROUTINE_NAME, TRIM(P.RDB$PARAMETER_NAME) AS ARG_NAME,
       P.RDB$PARAMETER_TYPE AS DIRECTION_ID, P.RDB$PARAMETER_NUMBER AS ARG_POS,
       CASE WHEN P.RDB$FIELD_SOURCE STARTING WITH 'RDB$' THEN '-' ELSE TRIM(P.RDB$FIELD_SOURCE) END AS DOMAIN_NAME,
       P.RDB$PARAMETER_MECHANISM AS ARG_MECHANISM, P.RDB$RELATION_NAME AS SOURCE_TABLE,
       P.RDB$FIELD_NAME AS SOURCE_COLUMN, P.RDB$NULL_FLAG AS REQUIRED_FLAG,
       P.RDB$COLLATION_ID AS PARAM_COLLATION, F.RDB$CHARACTER_SET_ID AS CHARSET_ID,
       F.RDB$FIELD_TYPE AS TYPE_ID, F.RDB$FIELD_LENGTH AS FIELD_LEN,
       CAST(P.RDB$DEFAULT_SOURCE AS VARCHAR(120)) AS ARG_DEFAULT
FROM RDB$PROCEDURE_PARAMETERS P JOIN RDB$FIELDS F ON P.RDB$FIELD_SOURCE=F.RDB$FIELD_NAME
WHERE P.RDB$PACKAGE_NAME IS NULL AND P.RDB$PROCEDURE_NAME IN ('P_EDITAR','P_DOMINIO')
ORDER BY P.RDB$PROCEDURE_NAME,P.RDB$PARAMETER_TYPE,P.RDB$PARAMETER_NUMBER;
ROLLBACK;
QUIT;
`;

export async function checkNativeProcedures(options, readCatalog) {
  const runtime = dirname(options.libraryPath);
  assert.ok(options.host === '127.0.0.1' && options.database === 'console_lab' && options.username === 'PROBE_USER');
  assert.ok(dirname(runtime) === resolve('.test-data') && /^fb3-fixture-/.test(basename(runtime)));
  assert.equal(realpathSync(runtime),runtime);
  assert.ok(Number.isInteger(options.port));
  const conf = readFileSync(resolve(runtime,'firebird.conf'),'utf8').split(/\r?\n/);
  assert.ok(conf.includes('RemoteBindAddress = 127.0.0.1') && conf.includes('RemoteServicePort = ' + options.port));
  assert.ok(readFileSync(resolve(runtime,'databases.conf'),'utf8').split(/\r?\n/)
    .includes('console_lab = ' + resolve(runtime,'laboratorio.fdb')));

  // An independent connection simulates concurrent changes in this fixture only.
  // Never invoke the procedure or place credentials in the command line or logs.
  function changeFixture(ddl) {
    const result = spawnSync(resolve(runtime,'isql.exe'),
      ['-bail','-q','-charset','UTF8','-role','CONSULTA','127.0.0.1/' + options.port + ':console_lab'], {
        cwd:runtime, windowsHide:true, timeout:15000, input:ddl + ';\nCOMMIT;\nQUIT;\n',
        env:{...process.env,FIREBIRD:runtime,FIREBIRD_TMP:runtime,FIREBIRD_LOCK:runtime,
          ISC_USER:options.username,ISC_PASSWORD:options.password},
      });
    assert.equal(result.status,0,'Não foi possível preparar a alteração concorrente de teste.');
  }
  const snapshot = (table='') => runFirebirdWorker(options, {
    mode:'schema', task:'procedure-snapshot', operation:table ? 'alter' : 'create', table,
  });
  async function editable(table) {
    const r = await snapshot(table);
    assert.ok(!r.issue && !r.readOnly, r.issue || r.readOnly);
    return r;
  }
  const inspect = (operation, table, base, draft) => runFirebirdWorker(options, {
    mode:'schema', task:'procedure-review', operation, table, base, draft,
  });
  async function propose(operation, table, base, draft) {
    const review = await inspect(operation,table,base,draft);
    assert.ok(!review.issue, review.issue);
    assert.ok(review.hash && review.ddl && review.after);
    assert.doesNotMatch(review.ddl, /\bSET\s+TERM\b/i);
    return {
      review, payload: {mode:'mutation',procedureDefinition:true,operation,table,base,draft,reviewHash:review.hash},
    };
  }
  const apply = async payload => {
    const result = await runFirebirdWorker(options,payload,()=>{});
    assert.equal(result.affected,1);
  };
  const rows = async () => (await runFirebirdWorker(options, {
    mode:'rows',object:{kind:'table',name:'TESTE_EDICAO'},
  })).rows;
  const descriptors = () => readCatalog().split(/\r?\n/).map(s=>s.trimEnd()).filter(Boolean)
    .map(line=>line.replace(/^(ARG_DEFAULT\s+)(?:=|DEFAULT)\s*/i,'$1'));
  const param = (name,type,defaultValue=null) => ({name,type,notNull:false,defaultValue});
  const table = 'P_EDITAR';
  const initial = await editable(table);
  const draft = {...initial.draft,body:initial.draft.body.replace('TOTAL = N + 1;', 'TOTAL = N + 2;')};
  const beforeGrant = await propose('alter',table,initial.base,draft);
  changeFixture('GRANT SELECT ON TESTE_EDICAO TO PROCEDURE P_EDITAR');
  await assert.rejects(runFirebirdWorker(options,beforeGrant.payload,()=>assert.fail('GRANT mudou')),{code:'VALIDATION'});
  const original = descriptors();
  assert.ok(original.some(v=>/^EXECUTE_GRANTS\s+1$/.test(v)));
  assert.ok(original.some(v=>/^PROCEDURE_GRANTS\s+1$/.test(v)));
  assert.ok(original.some(v=>/^MOVEMENT_ID\s+\d+$/.test(v)));
  assert.ok(original.some(v=>/^MOVEMENT_EXECUTE\s+1$/.test(v)));
  assert.ok(original.some(v=>/^MOVEMENT_SELECT\s+1$/.test(v)));
  assert.equal(original.filter(v=>/^VALID_CODE\s+1$/.test(v)).length,3);
  assert.ok(original.some(v=>/^SOURCE_TABLE\s+TESTE_EDICAO$/.test(v)));
  assert.ok(original.some(v=>/^DOMAIN_NAME\s+D_ROTULO$/.test(v)));

  const state = await editable(table);
  assert.deepEqual(state.draft,initial.draft);
  assert.match(state.version,/^3\./);
  assert.deepEqual(state.draft.inputs.map(p=>[p.name,p.defaultValue]),[['QTD','3']]);
  assert.equal(state.draft.outputs[0].name,'TOTAL');
  assert.match(state.draft.declarations,/BEGIN no comentário/);
  assert.match(state.draft.declarations,/DECLARE VARIABLE N INTEGER;/);
  assert.match(state.draft.body,/BEGIN[\s\S]+IF[\s\S]+BEGIN[\s\S]+SUSPEND;[\s\S]+END\s+END/i);
  const dependent = d=>d.direction==='usedBy' && d.object==='P_USA_EDITAR';
  assert.ok(state.dependencies.some(dependent));
  const { review, payload } = await propose('alter',table,state.base,draft);
  assert.match(review.ddl,/^ALTER PROCEDURE\s+"P_EDITAR"/i);
  assert.match(review.before,/TOTAL = N \+ 1/);
  assert.match(review.after,/TOTAL = N \+ 2/);
  assert.ok(review.dependencies.some(dependent));
  assert.ok((await inspect('alter',table,state.base,{...draft,inputs:[]})).issue);
  // The original body is valid with this extra output. The dependent contract alone must block it.
  const blocked = await inspect('alter',table,state.base,{
    ...draft,outputs:[...draft.outputs,param('EXTRA','INTEGER')],
  });
  assert.match(blocked.issue ?? '',/depend|contrato|assinatura/i);
  assert.ok((await inspect('alter',table,state.base,{...draft,body:'BEGIN CAMPO_INEXISTENTE = 1; END'})).issue);
  assert.equal((await editable(table)).base,state.base);
  await assert.rejects(runFirebirdWorker(options,payload,()=>{throw Error('Revogação de teste');}),{code:'FORBIDDEN'});
  assert.equal((await editable(table)).base,state.base);
  await apply(payload);
  const saved = await editable(table);
  assert.deepEqual(saved.draft,draft);
  assert.ok(saved.dependencies.some(dependent));
  await assert.rejects(runFirebirdWorker(options,payload,()=>assert.fail('Revisão obsoleta')),{code:'VALIDATION'});
  console.log('ALTER, blocos aninhados, dependente, assinatura, PSQL inválido, revogação e revisão vencida verificados.');

  const domain = await editable('P_DOMINIO');
  assert.deepEqual(domain.draft.inputs.map(p=>p.defaultValue),["''","'café d''hoje'",'NULL']);
  assert.deepEqual(domain.draft.inputs.map(p=>p.type.replaceAll('"','')),[
    'D_ROTULO','TYPE OF D_ROTULO','TYPE OF COLUMN TESTE_EDICAO.NOME',
  ]);
  assert.match(domain.draft.declarations,/'BEGIN; END';/);
  assert.match(domain.draft.declarations,/DECLARE VARIABLE V TYPE OF COLUMN TESTE_EDICAO\.NOME;/);
  const changed = {...domain.draft,body:domain.draft.body.replace('ECO = V;', 'ECO = COALESCE(V, T);')};
  await apply((await propose('alter','P_DOMINIO',domain.base,changed)).payload);
  assert.deepEqual((await editable('P_DOMINIO')).draft,changed);
  assert.deepEqual(descriptors(),original);
  for (const name of ['P_CURSOR','P_INTERNA']) {
    const unsupported = await snapshot(name);
    assert.ok(unsupported.readOnly || unsupported.issue, name + ' deve ficar protegida.');
  }
  console.log('Domínio, TYPE OF, coluna, defaults, acentos, texto vazio, declarações, identidades e GRANT nos dois sentidos preservados. Cursor e função local protegidos.');

  changeFixture('CREATE DOMAIN D_VERSAO AS VARCHAR(12)');
  const typed = {
    inputs:[{name:'ENTRADA',type:'TYPE OF D_VERSAO',notNull:false,defaultValue:null}],
    outputs:[],declarations:'',body:'BEGIN IF (ENTRADA IS NULL) THEN EXIT; END',
  };
  const beforeResize = await propose('create','P_TIPADA',(await editable('')).base,typed);
  changeFixture('ALTER DOMAIN D_VERSAO TYPE VARCHAR(32)');
  await assert.rejects(runFirebirdWorker(options,beforeResize.payload,()=>assert.fail('Domínio mudou')),{code:'VALIDATION'});
  const afterResize = await propose('create','P_TIPADA',(await editable('')).base,typed);
  assert.notEqual(beforeResize.review.hash,afterResize.review.hash);
  await apply(afterResize.payload);
  const created = await editable('P_TIPADA');
  assert.equal(created.draft.inputs[0].type.replaceAll('"',''),'TYPE OF D_VERSAO');
  console.log('Revisões obsoletas rejeitadas após mudança de permissão e do domínio referenciado em TYPE OF.');

  const create = await editable('');
  const newName = 'P_CRIADA';
  const definition = {
    inputs:[],outputs:[],declarations:'',
    body:'BEGIN\n  INSERT INTO TESTE_EDICAO (ID) VALUES (555);\nEND',
  };
  assert.deepEqual(await rows(),[]);
  const creation = await propose('create',newName,create.base,definition);
  assert.match(creation.review.ddl,/^CREATE PROCEDURE\s+"P_CRIADA"/i);
  assert.deepEqual(await rows(),[]);
  await apply(creation.payload);
  assert.deepEqual((await editable(newName)).draft,definition);
  assert.deepEqual(await rows(),[]);
  assert.ok((await inspect('create',newName,create.base,definition)).issue);
  console.log('CREATE confirmado sem invocar o corpo, sem executar INSERT e sem substituir um objeto existente.');

  // Use the same list states for CREATE and ALTER. Re-read the committed PSQL,
  // parameters, grants and procedure id through fresh connections after each step.
  const movement = 'SP_ATUALIZA_MOVIMENTO';
  const documentType = 'VARCHAR(20) CHARACTER SET WIN1252';
  const plainTypes = params => params.map(p=>({...p,type:p.type.replaceAll('"','')}));
  function comparable(d) {
    return {...d,inputs:plainTypes(d.inputs),outputs:plainTypes(d.outputs),
      declarations:d.declarations.replaceAll('\r\n','\n').trim(),body:d.body.replaceAll('\r\n','\n')};
  }
  async function roundTrip(name,expected) {
    const current = await editable(name);
    assert.deepEqual(comparable(current.draft),comparable(expected),name);
    assert.deepEqual(descriptors(),original);
    assert.deepEqual(await rows(),[],'A revisão ou aplicação invocou o corpo da procedure.');
    return current;
  }
  const start = await roundTrip(movement,{
    inputs:[param('P_DOCUMENTO',documentType)],outputs:[param('REGISTROS','INTEGER')],
    declarations:'DECLARE VARIABLE V_CONTADOR INTEGER;',body:'BEGIN REGISTROS = 1; SUSPEND; END',
  });
  assert.ok(!start.dependencies.some(d=>d.direction==='usedBy'));
  const added = {
    inputs:[param('P_DOCUMENTO',documentType,"''"),param('P_ROTULO','D_ROTULO',"'café'"),
      param('P_TIPO','TYPE OF D_ROTULO','NULL')],
    outputs:[param('REGISTROS','INTEGER'),param('ROTULO','D_ROTULO')],
    declarations:'DECLARE VARIABLE V_CONTADOR INTEGER;\nDECLARE VARIABLE V_ROTULO TYPE OF D_ROTULO;\n',
    body:'BEGIN\n  INSERT INTO TESTE_EDICAO (ID) VALUES (777);\n  REGISTROS = 1;\n  SUSPEND;\nEND',
  };
  const edited = {
    ...added,
    inputs:[added.inputs[0],param('P_ROTULO','TYPE OF COLUMN TESTE_EDICAO.NOME',"'novo'"),added.inputs[2]],
    outputs:[added.outputs[0],param('TEXTO','TYPE OF D_ROTULO')],
    declarations:"DECLARE VARIABLE V_CONTADOR INTEGER;\nDECLARE VARIABLE V_TEXTO TYPE OF COLUMN TESTE_EDICAO.NOME = '';\n",
  };
  const removed = {
    ...edited,inputs:[edited.inputs[0]],outputs:[edited.outputs[0]],
    declarations:'DECLARE VARIABLE V_CONTADOR INTEGER;\n',
  };
  let current = start;
  for (const [suffix,next] of [['ADD',added],['EDIT',edited],['DEL',removed]]) {
    const update = await propose('alter',movement,current.base,next);
    assert.match(update.review.ddl,/WIN1252/);
    if (suffix === 'ADD') {
      await assert.rejects(runFirebirdWorker(options,update.payload,()=>{
        throw Error('Revogação após editar as listas');
      }),{code:'FORBIDDEN'});
      assert.equal((await roundTrip(movement,start.draft)).base,start.base);
    }
    await apply(update.payload);
    await assert.rejects(runFirebirdWorker(options,update.payload,()=>assert.fail('Revisão vencida')),{code:'VALIDATION'});
    current = await roundTrip(movement,next);

    const name = 'P_LISTAS_' + suffix;
    const fresh = await propose('create',name,(await editable('')).base,next);
    await apply(fresh.payload);
    await roundTrip(name,next);
  }
  console.log('Listas de entrada, saída e variáveis locais em CREATE e ALTER, WIN1252, padrões, tipos, rollback e GRANT preservados.');
}
