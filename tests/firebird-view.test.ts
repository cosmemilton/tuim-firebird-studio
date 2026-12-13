import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {scan}=require('../scripts/firebird-catalog-view.cjs') as {scan(sql:string,old?:boolean):{select:string;check:boolean}};
test('o editor preserva SELECT, CTE, comentários e ponto-e-vírgula dentro de texto',()=>{
  const sql="WITH v AS (SELECT 'texto; d''hoje' FROM RDB$DATABASE) SELECT * FROM v";
  assert.deepEqual(scan(sql+'; -- fim'),{select:sql,check:false});
  assert.deepEqual(scan('SELECT * FROM X WHERE C=1 WITH CHECK OPTION',true),{select:'SELECT * FROM X WHERE C=1',check:true});
  assert.equal(scan("SELECT 'WITH CHECK OPTION' FROM X").check,false);
  assert.equal(scan('/* nota */ SELECT "COL;UNA" FROM X').check,false);
});
test('o editor só aceita uma consulta e não permite mudar o CHECK OPTION',()=>{
  for(const sql of ['', 'UPDATE X SET ID=1','WITH V AS (SELECT ID FROM X)', 'SELECT ?', 
    'SELECT ID FROM X; SELECT ID FROM X','SELECT ID FROM X WITH CHECK OPTION','SELECT ID FROM X FOR UPDATE',
    'SELECT NEXT VALUE FOR S FROM X','SELECT GEN_ID(S, 1) FROM X','SELECT /* comentário incompleto','SELECT q\'[texto]\' FROM X'])
    assert.throws(()=>scan(sql), e=>Boolean(e && typeof e==='object' && 'schemaIssue' in e));
});
