import assert from 'node:assert/strict';
import test from 'node:test';
import { readSelect } from '../src/lib/read-select';
import type { FirebirdCatalog } from '../src/lib/firebird-catalog';

const catalog: FirebirdCatalog = { metadata:{ version:null,ods:null,pageSize:null,pages:null,allocatedBytes:null,dialect:null,charset:null },
  groups:[{kind:'table',count:1,names:['CLIENTES']},{kind:'view',count:1,names:['Meus Pedidos']}] };
test('editor converte um único SELECT em identificadores e valores separados', () => {
  const result=readSelect("SELECT FIRST 10 id, nome FROM clientes WHERE nome = 'D''Ávila' ORDER BY id DESC;", catalog);
  assert.deepEqual(result,{ object:{kind:'table',name:'CLIENTES'},options:{first:10,columns:['ID','NOME'],
    where:{column:'NOME',value:"D'Ávila"},order:{column:'ID',descending:true}} });
  assert.equal(readSelect('select * from "Meus Pedidos" where id is null',catalog).object.kind,'view');
  assert.throws(()=>readSelect('SELECT * FROM OUTRA',catalog));
  assert.throws(()=>readSelect('SELECT * FROM CLIENTES; SELECT * FROM CLIENTES',catalog));
  assert.throws(()=>readSelect('DELETE FROM CLIENTES',catalog));
  assert.throws(()=>readSelect('SELECT FIRST 51 * FROM CLIENTES',catalog));
});
