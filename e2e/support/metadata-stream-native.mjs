import assert from 'node:assert/strict';
import {fork} from 'node:child_process';
import {once} from 'node:events';
import {createHash} from 'node:crypto';

async function run(base, request, capture = true) {
  const worker = fork('scripts/firebird-catalog-export-stream.cjs', [], { execArgv:[], silent:true, windowsHide:true });
  const exit = once(worker,'close');
  const timer = setTimeout(() => worker.kill('SIGKILL'), 210_000);
  const chunks = [];
  let bytes = 0;
  let ready = false;
  const hash = createHash('sha256');
  worker.on('message', value => { if(value==='ready') ready = true; });
  worker.send({ ...base, ...request });
  try {
    for await(const chunk of worker.stdout) {
      bytes += chunk.length;
      hash.update(chunk);
      if (capture) chunks.push(chunk);
    }
    return { bytes, ready, sha:hash.digest('hex'), code:(await exit)[0],
      text:capture ? Buffer.concat(chunks).toString('utf8') : '' };
  } finally { clearTimeout(timer); if(worker.exitCode===null) worker.kill('SIGKILL'); }
}

export const metadataStreamFixture = [
    'CREATE TABLE EXPORT_NATIVO (ID BIGINT, N NUMERIC(18,4), DESCRICAO VARCHAR(1200), TEXTO BLOB SUB_TYPE TEXT, BIN BLOB SUB_TYPE 0, RAW CHAR(3) CHARACTER SET OCTETS, OK BOOLEAN);',
    'CREATE TABLE SEM_ACESSO_EXPORT (ID INTEGER);',
    'GRANT SELECT ON EXPORT_NATIVO TO CONSULTA;',
    'COMMIT;',
    "INSERT INTO EXPORT_NATIVO VALUES (9007199254740993, -123.4321, RPAD('Canção de O''Brien ', 1000, 'x'), 'Ação d''hoje', x'00faff', x'01e3ff', TRUE);",
    'INSERT INTO EXPORT_NATIVO VALUES (9007199254740994, NULL, NULL, NULL, NULL, NULL, FALSE);',
    'COMMIT;',
  ].join('\n');
export const metadataStreamLargeFixture = [
      'CREATE TABLE EXPORT_GIGA (ID INTEGER, TEXTO VARCHAR(8040));',
      'GRANT SELECT ON EXPORT_GIGA TO CONSULTA;',
      'COMMIT;',
      'SET TERM ^ ;',
      "EXECUTE BLOCK AS DECLARE N INTEGER = 0; BEGIN WHILE (N < 135000) DO BEGIN INSERT INTO EXPORT_GIGA VALUES (:N, RPAD('x',8000,'x')); N = N+1; END END^",
      'SET TERM ; ^',
      'COMMIT;',
    ].join('\n');

export async function verifyNativeMetadataStream(base, restore, large) {
  const req = { tables:['EXPORT_NATIVO'], first:0, commitEvery:1 };
  const result = await run(base, req);
  assert.equal(result.code,0,JSON.stringify({code:result.code,ready:result.ready}));
  assert(result.ready);
  assert.match(result.text, /9007199254740993, -123\.4321/);
  assert.match(result.text, /Canção de O''Brien/);
  assert.match(result.text, /'x*xxxxxxxxx'|x{50}/);
  assert.equal(result.text.split('COMMIT WORK;').length - 1, 2);
  restore(result.text);
  const sample = await run(base, {...req,first:1,commitEvery:0});
  assert.equal(sample.code,0);
  assert.equal(sample.text.split('INSERT INTO').length-1,1);
  assert.match(sample.text, /ha mais registros/);
  const denied = await run(base, { ...req, tables:['SEM_ACESSO_EXPORT'] });
  assert.equal(denied.ready,false);
  assert.equal(denied.bytes,0);
  assert.equal(denied.code,16);
  if (large) {
    const stress = await run(base, {tables:['EXPORT_GIGA'], first:0, commitEvery:500}, false);
    assert.equal(stress.code,0);
    assert(stress.bytes > 1024**3);
    console.log({syntheticFirebirdGB:stress.bytes, sha256:stress.sha});
  }
  console.log('Smoke Firebird nativo: limites, UTF8/WIN1252, BLOB binário/texto, OCTETS, números e COMMIT por lote.');
}

