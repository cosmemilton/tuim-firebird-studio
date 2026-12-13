import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDraft } from '../src/server/firebird-structure';
import type { SchemaDraft } from '../src/lib/firebird-schema';
const { sqlType, compatible, literal, ident } = require('../scripts/firebird-catalog-types.cjs');
const key='d'.repeat(64);
const draft=(data:unknown)=>validateDraft('ITENS',data as SchemaDraft,key);

test('o servidor só admite alterações estruturadas e exige uma referência válida do esquema',()=>{
  const valid={kind:'table',changes:[{original:'ID',name:'ID',required:true}]};
  assert.deepEqual(draft(valid),valid);
  for(const item of [
    {...valid,sql:'DROP TABLE T'},
    {...valid,changes:[{name:'X',type:{type:'INTEGER); DROP TABLE T'}}]},
    {...valid,changes:[{name:'X',default:{mode:'expression',value:'CURRENT_USER'}}]},
    {...valid,changes:[{name:'X',auto:{mode:'sequence',next:'2 + 1'}}]},
    {...valid,changes:[{name:'X',type:{domain:'DM',type:'INTEGER'}}]},
    {kind:'domain',name:'OUTRO',create:false,required:true},
    {kind:'domain',name:'ITENS',create:true,type:{type:'INTEGER'}},
  ]) assert.throws(()=>draft(item),{code:'VALIDATION'});
  assert.throws(()=>validateDraft('ITENS',valid as SchemaDraft,'x'),{code:'VALIDATION'});
  assert.equal(ident('VAL"OR'),'"VAL""OR"');
});
test('padrões exatos e limites de NUMERIC(12,4) sem arredondamento binário',()=>{
  const type='NUMERIC(12,4)';
  assert.equal(literal('-99999999.9999',type),'-99999999.9999');
  assert.equal(literal('0.0001',type),'0.0001');
  for(const bad of ['100000000','-100000000.0000','1.00001','1e9','1,00','NOW','2+2']) assert.throws(()=>literal(bad,type));
  assert.equal(literal("d'Água",'VARCHAR(6)'),"'d''Água'");
  assert.equal(literal('9223372036854775807','BIGINT'),'9223372036854775807');
  assert.throws(()=>literal('9223372036854775808','BIGINT'));
  assert.throws(()=>literal('2026-02-29','DATE'));
  assert.throws(()=>literal('2026-01-01 12:00:00 x','TIMESTAMP'));
  assert.equal(literal('2026-01-01 12:00:00','TIMESTAMP'),"TIMESTAMP '2026-01-01 12:00:00'");
});
test('tipos e nomes respeitam a versão e impedem conversões destrutivas',()=>{
  assert.throws(()=>sqlType({type:'BOOLEAN'},2));
  const numeric={type:'DECIMAL',precision:38,scale:4};
  assert.throws(()=>sqlType(numeric,3));
  assert.equal(sqlType(numeric,5),'DECIMAL(38,4)');
  assert.throws(()=>ident('X'.repeat(32),3));
  assert.equal(ident('X'.repeat(63),5).length,65);
  assert.throws(()=>compatible('NUMERIC(12,4)','NUMERIC(11,4)'),/overflow/);
  assert.throws(()=>compatible('NUMERIC(15,4)','NUMERIC(15,2)'),/arredondar/);
  assert.throws(()=>compatible('BIGINT','INTEGER'));
  assert.throws(()=>compatible('VARCHAR(20)','VARCHAR(19)'));
  assert.throws(()=>compatible('BLOB SUB_TYPE TEXT','VARCHAR(1024)'));
  assert.doesNotThrow(()=>compatible('NUMERIC(12,4)','NUMERIC(15,4)'));
  assert.doesNotThrow(()=>compatible('VARCHAR(31)','VARCHAR(32)'));
});
