import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { parseProcedureDraft } from '../src/server/firebird-procedure';
import type { ProcedureDraft, ProcedureParam, ProcedureSnapshot, ProcedureReview } from '../src/lib/firebird-procedure';

const require = createRequire(import.meta.url);
type Local = {start:number;end:number;hasComments:boolean;param:ProcedureParam};
const { build, parameter, snapshot, review, applyProcedure } = require('../scripts/firebird-catalog-procedure.cjs') as {
  build(op:string, name:string, draft:ProcedureDraft, original?:ProcedureDraft):{ddl:string;source:string;signatureChanged:boolean};
  parameter(row:unknown[]):{param:ProcedureParam};
  snapshot(db:object, op:string, name:string):Promise<ProcedureSnapshot & {locals:Local[]}>;
  review(db:object, req:object):Promise<ProcedureReview & {signatureChanged:boolean}>;
  applyProcedure(db:object, req:object):Promise<number>;
};
const { splitSource } = require('../scripts/firebird-catalog-proc-psql.cjs') as {
  splitSource(source:string, locals?:Local[]):Pick<ProcedureDraft,'body'|'declarations'>;
};

const param = (name:string, type='INTEGER', defaultValue:string|null=null):ProcedureParam =>
  ({name,type,notNull:false,defaultValue});
const draft:ProcedureDraft = {
  inputs:[param('QTD','INTEGER','3')],outputs:[param('TOTAL')],
  declarations:'/* BEGIN */ DECLARE VARIABLE N INTEGER; -- índice\r\n  DECLARE VARIABLE TXT VARCHAR(60) = \'BEGIN; END\';\r\n',
  body:"BEGIN N = QTD; IF (N IS NOT NULL) THEN BEGIN TOTAL = CASE WHEN N > 0 THEN N ELSE 0 END; SUSPEND; END END"
};

test('o servidor só aceita o rascunho tipado, sem SQL pronto, destinos extras ou padrões de saída',()=>{
  const base='a'.repeat(64);
  assert.deepEqual(parseProcedureDraft('P_TESTE',base,draft),draft);
  for (const invalid of [
    {...draft, ddl:'ALTER PROCEDURE P_TESTE AS BEGIN END'},
    {...draft, id:'OUTRA_CONEXAO'},
    {...draft, inputs:[{...param('QTD'),statement:'SELECT 1 FROM RDB$DATABASE'}]},
    {...draft, outputs:[param('TOTAL','INTEGER','0')]},
    {...draft, body:'\x00BEGIN END'},
    {...draft, declarations:'x'.repeat(64001)},
  ]) assert.throws(()=>parseProcedureDraft('P_TESTE',base,invalid),/Confira/);
  assert.throws(()=>parseProcedureDraft('P_TESTE','alterada',draft),/Confira/);
});

test('procedure preserva declarações, literais, CRLF e blocos aninhados sem SET TERM',()=>{
  const source = draft.declarations + draft.body;
  assert.deepEqual(splitSource(source),{body:draft.body,declarations:draft.declarations});
  const {ddl} = build('alter','P_TESTE',{...draft,declarations:draft.declarations.replaceAll('\r\n','\n')},draft);
  assert.ok(ddl.startsWith('ALTER PROCEDURE "P_TESTE"'));
  assert.ok(ddl.endsWith(source));
  const padded = {...draft,declarations:'  '+draft.declarations};
  assert.throws(()=>build('alter','P_TESTE',padded,padded),/declarações não pode ser preservada/);
  assert.doesNotMatch(ddl,/SET TERM/i);
  assert.match(build('create','P_GRAVA',{inputs:[],outputs:[],declarations:'',
    body:'BEGIN INSERT INTO T (ID) VALUES (1); UPDATE T SET ID=ID+1; END'}).ddl,/^CREATE PROCEDURE/);
});

test('procedure preserva domínios, TYPE OF, padrões vazios, nulos e ausentes',()=>{
  const metadata = (mode:number, value:string|null, column = false) => parameter([
    0,0,'TXT ',mode,'D_ROTULO ',column ? 'T ' : null,column ? 'C ' : null,0,value,value !== null ? 1 : 0,
    37,0,null,0,20,'UTF8 ',null,null,null,null,null
  ]).param;
  assert.deepEqual(metadata(0,"= ''"),param('TXT','"D_ROTULO"',"''"));
  assert.deepEqual(metadata(1,null),param('TXT','TYPE OF "D_ROTULO"'));
  assert.deepEqual(metadata(1,'DEFAULT NULL',true),param('TXT','TYPE OF COLUMN "T"."C"','NULL'));
  const inputs = [param('P','"D_ROTULO"',"''"),param('Q','TYPE OF D_ROTULO',"'café d''hoje'"),
    param('R','TYPE OF COLUMN T.C','NULL'),param('S','DECIMAL(12, 4)','0.0012')];
  const ddl = build('create','P_DOMINIO',{...draft,inputs}).ddl;
  assert.match(ddl,/"P" "D_ROTULO" = '',/);
  assert.match(ddl,/"Q" TYPE OF D_ROTULO = 'café d''hoje'/);
  assert.match(ddl,/"R" TYPE OF COLUMN T.C = NULL/);
  assert.throws(()=>build('create','P',{...draft,inputs:[...inputs,param('X')]}),/fim/);
  assert.throws(()=>build('create','P',{...draft,inputs:[param('P','VARCHAR(10)','')]}),/literal SQL/);
});

test('a lista de variáveis preserva intervalos UTF-16, aspas, comentários e collation',()=>{
  const a='DECLARE VARIABLE "x""y" VARCHAR(10) NOT NULL COLLATE "PT_BR" = \'-- ;\';';
  const b='DECLARE /* interna */ n TYPE OF COLUMN "Itens".VALOR DEFAULT 0;';
  const c="DECLARE d DATE = DATE /* observação */ '2026-12-12';";
  const d="DECLARE t VARCHAR(2) = '' /* entre literal e fim */;";
  const source='/* 😀 antes */\r\n'+a+' -- manter\r\n'+b+'\n'+c+'\n'+d+'\r\nBEGIN END';
  const locals:Local[]=[];
  const parts=splitSource(source,locals);
  assert.equal(parts.declarations+parts.body,source);
  assert.deepEqual(locals.map(v=>source.slice(v.start,v.end)),[a,b,c,d]);
  assert.deepEqual(locals.map(v=>v.hasComments),[false,true,true,true]);
  assert.deepEqual(locals.map(v=>v.param),[
    {...param('"x""y"','VARCHAR(10) COLLATE "PT_BR"',"'-- ;'"),notNull:true},
    param('N','TYPE OF COLUMN "Itens".VALOR','0'),param('D','DATE',"DATE '2026-12-12'"),param('T','VARCHAR(2)',"''"),
  ]);
});

test('o servidor protege declarações com comentários internos em alterações diretas',()=>{
  const original = {...draft,declarations:'DECLARE VARIABLE N /* unidade */ INTEGER;\n'};
  assert.throws(()=>build('alter','P',draft,original),/comentário interno/);
  assert.throws(()=>build('alter','P',{...draft,declarations:''},original),/comentário interno/);
  const changed = {...draft,declarations:original.declarations+'DECLARE VARIABLE V INTEGER;\n'};
  assert.match(build('alter','P',changed,original).ddl,/unidade/);
});

test('ALTER identifica mudanças de assinatura e preserva nomes delimitados existentes e o modo de execução',()=>{
  for (const changes of [
    {inputs:[]},{inputs:[param('QTD','BIGINT','3')]},{inputs:[param('QTD')]},
    {inputs:[{...param('QTD','INTEGER','3'),notNull:true}]},{outputs:[param('RENOMEADO')]},
  ]) assert.equal(build('alter','P',{...draft,...changes},draft).signatureChanged,true);
  const special={...draft,outputs:[param('Valor final')]};
  assert.equal(build('alter','P',special,special).signatureChanged,false);
  assert.throws(()=>build('alter','P',special,draft),/nomes/);
  assert.throws(()=>build('create','P',special),/nomes/);
  assert.throws(()=>build('alter','P',{...draft,body:'BEGIN TOTAL=QTD; END'},draft),/SUSPEND/);
  assert.throws(()=>build('alter','P',{...draft,outputs:[]},draft),/SUSPEND/);
  for (const declarations of [
    'DECLARE C CURSOR FOR (SELECT 1 FROM RDB$DATABASE);',
    'DECLARE PROCEDURE INNER_P AS BEGIN END',
    'DECLARE FUNCTION F RETURNS INTEGER AS BEGIN RETURN 1; END',
    'DECLARE VARIABLE X INTEGER; DELETE FROM T;', 'DECLARE VARIABLE X INTEGER',
    'DECLARE VARIABLE X INTEGER DEFAULT (SELECT 1 FROM T);',
  ]) assert.throws(()=>splitSource(declarations+'\nBEGIN END'));
});

test('procedure rejeita comandos independentes, injeção, SQL dinâmico e código externo',()=>{
  for (const body of [
    "BEGIN END; DROP PROCEDURE P; BEGIN END","BEGIN EXECUTE /* comentário */ STATEMENT 'DELETE FROM T'; END",
    "BEGIN IN AUTONOMOUS TRANSACTION DO BEGIN DELETE FROM T; END END",
    'BEGIN EXECUTE BLOCK AS BEGIN END END', 'BEGIN GRANT EXECUTE ON PROCEDURE P TO PUBLIC; END',
    'BEGIN EXTERNAL NAME \'lib!entry\' ENGINE UDR END','BEGIN END; SET TERM ; ^',
    'BEGIN SUSPEND; END;', 'BEGIN IF (1=1) THEN BEGIN END','BEGIN /** /* */ END',
    "BEGIN X=q'[END]'; END", "BEGIN X='sem fim; END",'BEGIN\0 END'
  ]) assert.throws(()=>build('create','P',{...draft,body}));
  for (const type of ['INTEGER); DROP TABLE X; --','TYPE OF COLUMN T.X AS BEGIN END','INTEGER = 3','VARCHAR(0)'])
    assert.throws(()=>build('create','P',{...draft,inputs:[param('A',type)]}));
  for (const value of ["''; DROP PROCEDURE P","1 OR 1=1","'a' 'b'",'NULL, Y INTEGER'])
    assert.throws(()=>build('create','P',{...draft,inputs:[param('A','INTEGER',value)]}));
  assert.throws(()=>build('create','BAD NAME',draft));
});

function integerRow(name:string, direction:number, position=0, value:string|null=null, comment:string|null=null):unknown[] {
  return [direction,position,name,0,'RDB$123',null,null,0,value,value==null?0:1,8,0,0,0,4,null,null,null,null,null,comment];
}

function fixture(version='3.0.14') {
  let source = draft.declarations + draft.body;
  const prepared:string[] = [], executed:string[] = [];
  const permissions = [['TEST','OWNER','X',0,null,8]];
  const received = [['P','OWNER','S',0,null,5,0,'T']];
  const state={dependent:true,owner:'OWNER',after:()=>{},params:[
    integerRow('QTD',0,0,'= 3','Quantidade'),integerRow('TOTAL',1),
  ]};
  const data = (sql:string) => {
    if (sql.includes('MON$SQL_DIALECT')) return [[version,3,'USER','ROLE','DB']];
    if (sql.includes('FROM RDB$DATABASE')) return [['UTF8']];
    if (sql.includes('RDB$PROCEDURE_SOURCE')) return [[source]];
    if (sql.includes('RDB$PROCEDURE_PARAMETERS')) return state.params;
    if (sql.includes('RDB$PRIVILEGE')) return sql.includes('RDB$USER_TYPE=5') ? permissions.concat(received) : permissions;
    if (sql.includes('RDB$PROCEDURES')) {
      const inputs=state.params.filter(p=>p[0]===0).length;
      return [['P',23,state.owner,1,inputs,state.params.length-inputs,1,null,null,0]];
    }
    if (sql.includes('WHERE RDB$DEPENDED_ON_TYPE=5') && !state.dependent) return [];
    if (sql.includes('RDB$DEPENDENCIES')) return [[5,'P_LINK',null]];
    throw Error('Consulta imprevista no catálogo.');
  };
  return {
    prepared, executed, permissions, received, state,
    async query(sql:string) {return {rows:data(sql),truncated:false};},
    async prepareDdl(sql:string) {prepared.push(sql);},
    async execute(sql:string) {executed.push(sql);source = sql.split('\nAS\n')[1];state.after();return 1;},
  };
}

test('procedure revisa sem executar, reapura dependências, compara grants e aplica apenas o ALTER gerado',async ()=>{
  const db=fixture();
  const current=await snapshot(db,'alter','P');
  assert.equal(current.readOnly,undefined);
  assert.deepEqual(current.locals.map(v=>v.param.name),['N','TXT']);
  assert.deepEqual((await snapshot(db,'create','')).locals,[]);
  assert.deepEqual(current.dependencies.map(d=>d.direction),['uses','usedBy']);
  const change={operation:'alter',table:'P',base:current.base,draft:{...draft,body:'BEGIN TOTAL=QTD; SUSPEND; END'}};
  await assert.rejects(review(db,{...change,draft:{...draft,outputs:[param('SOMA')]}}),/dependem/);
  const result=await review(db,change);
  assert.equal(result.signatureChanged,false);
  assert.deepEqual(db.prepared,[result.ddl]);
  assert.deepEqual(db.executed,[]);
  assert.match(result.before,/DECLARE VARIABLE N INTEGER/);
  await assert.rejects(applyProcedure(db,{...change,reviewHash:'outra'}),/revisão/);
  db.permissions[0][3]=1;
  await assert.rejects(applyProcedure(db,{...change,reviewHash:result.hash}),/mudaram/);
  db.permissions[0][3]=0;
  // A grant to the procedure on a different relation also expires the proof.
  db.received[0][7]='OUTRA_TABELA';
  await assert.rejects(applyProcedure(db,{...change,reviewHash:result.hash}),/mudaram/);
  db.received[0][7]='T';
  assert.deepEqual(db.executed,[]);
  await applyProcedure(db,{...change,reviewHash:result.hash,ddl:'DROP PROCEDURE P'});
  assert.deepEqual(db.executed,[result.ddl]);
});

test('ALTER sem dependentes admite CRUD e reordenação, mas revalida comentários, permissões, tipos e dependentes',async ()=>{
  function database(){
    const db=fixture();
    db.state.dependent=false;
    db.state.after=()=>{
      db.state.params=[
        integerRow('FATOR',0),integerRow('QTD',0,1,'= 5','Quantidade'),integerRow('SOMA',1),
      ];
    };
    return db;
  }
  const db=database();
  const {base}=await snapshot(db,'alter','P');
  const next={...draft,inputs:[param('FATOR'),param('QTD','INTEGER','5')],outputs:[param('SOMA')],
    body:'BEGIN SOMA=QTD*FATOR; SUSPEND; END'};
  const request={operation:'alter',table:'P',base,draft:next};
  for (const inputs of [[],[param('OUTRO')]]) {
    await assert.rejects(review(db,{...request,draft:{...next,inputs}}),/descrição/);
  }
  const changed=await review(db,request);
  assert.equal(changed.signatureChanged,true);
  assert.match(changed.ddl,/^ALTER PROCEDURE "P"/);
  assert.equal(db.executed.length,0);
  const apply=(target:typeof db)=>applyProcedure(target,{...request,reviewHash:changed.hash});
  db.state.dependent=true;
  await assert.rejects(apply(db),/mudaram/);
  assert.equal(db.executed.length,0);
  db.state.dependent=false;
  assert.equal(await apply(db),1);
  assert.deepEqual(db.executed,[changed.ddl]);
  for(const mutate of [
    (other:typeof db)=>{other.state.params[1][20]=null;},
    (other:typeof db)=>{other.state.params[1][14]=8;},
    (other:typeof db)=>{other.state.params[0][2]='NOME_DIFERENTE';},
    (other:typeof db)=>{other.state.owner='OUTRO';},
    (other:typeof db)=>{other.permissions.length=0;},
    (other:typeof db)=>{other.received.length=0;},
    (other:typeof db)=>{other.state.dependent=true;},
  ]){
    const other=database();
    const alter=other.state.after;
    other.state.after=()=>{alter();mutate(other);};
    await assert.rejects(apply(other),/revertida/);
    assert.deepEqual(other.executed,[changed.ddl]);
  }
});

test('CREATE vincula domínio, TYPE OF e coluna das variáveis à revisão e confere a assinatura final',async ()=>{
  const definition:ProcedureDraft={
    inputs:[param('A','D_TEXTO'),param('B','TYPE OF D_TEXTO')],
    outputs:[],body:'BEGIN END',
    declarations:'DECLARE VARIABLE V TYPE OF COLUMN "Itens"."Valor"; -- DECLARE Y OUTRO;\n',
  };
  function database() {
    let created=false;
    const state={size:12,columnScale:-2,rename:false};
    const refs:unknown[][]=[];
    const read=(sql:string,params:unknown[])=>{
      if (sql.includes('MON$SQL_DIALECT')) return [['3.0.14',3,'USER','ROLE','DB']];
      if (sql.includes('FROM RDB$DATABASE')) return [['UTF8']];
      if (sql.includes('FROM RDB$RELATION_FIELDS')) {
        refs.push(params);
        return [['RDB$480',8,1,4,null,8,state.columnScale]];
      }
      if (sql.includes('FROM RDB$FIELDS f')) {
        refs.push(params);
        return [['D_TEXTO',37,0,state.size*4,state.size]];
      }
      if (sql.includes('RDB$PROCEDURE_SOURCE')) return [[definition.declarations+definition.body]];
      if (sql.includes('RDB$PROCEDURES')) return created ? [['P',14,'OWNER',2,2,0,1,null,null,0]] : [];
      if (sql.includes('RDB$PROCEDURE_PARAMETERS')) return [state.rename?'ALTERADO':'A','B'].map((name,i)=>
        [0,i,name,i,'D_TEXTO',null,null,0,null,0,37,0,null,null,state.size,'UTF8',null,null,null,null,null]);
      if (sql.includes('RDB$PRIVILEGE') || sql.includes('RDB$DEPENDENCIES')) return [];
      throw Error('Consulta inesperada.');
    };
    return {
      state,refs,get created(){return created;},
      async query(sql:string,params:unknown[]=[]){return {rows:read(sql,params),truncated:false};},
      async prepareDdl(){},async execute(){created=true;return 1;},
    };
  }
  const db=database();
  const {base}=await snapshot(db,'create','');
  const request={operation:'create',table:'P',base,draft:definition};
  const {hash:reviewHash,signatureChanged}=await review(db,request);
  assert.equal(signatureChanged,false);
  assert.deepEqual(db.refs,[['Itens','Valor'],['D_TEXTO']]);
  db.state.size=32;
  await assert.rejects(applyProcedure(db,{...request,reviewHash}),/revisão/);
  db.state.size=12;
  db.state.columnScale=-4;
  await assert.rejects(applyProcedure(db,{...request,reviewHash}),/revisão/);
  assert.equal(db.created,false);
  db.state.columnScale=-2;
  assert.equal(await applyProcedure(db,{...request,reviewHash}),1);
  const mismatch=database();
  mismatch.state.rename=true;
  await assert.rejects(applyProcedure(mismatch,{...request,reviewHash}),/assinatura/);
  assert.equal(mismatch.created,true);
});

test('procedure mantém SQL SECURITY em Firebird 4 e 5 bloqueando a edição',async ()=>{
  for(const version of ['4.0.6','5.0.3']){
    const db=fixture(version);
    for(const operation of ['create','alter']){
      const result=await snapshot(db,operation,'P');
      assert.match(result.readOnly??'',/SQL SECURITY/);
      await assert.rejects(review(db,{operation,table:'P',base:result.base,draft}),/SQL SECURITY/);
    }
    assert.deepEqual(db.executed,[]);
    assert.deepEqual(db.prepared,[]);
  }
});
