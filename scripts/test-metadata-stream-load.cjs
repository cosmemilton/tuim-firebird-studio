'use strict';
// Stress the formatter through a bounded, drain-aware stream. This test is not
// a substitute for the Firebird/HTTP/browser smoke test. No file is retained.
const assert = require('node:assert/strict');
const {PassThrough, Writable} = require('node:stream');
const {once} = require('node:events');
const {pipeline} = require('node:stream/promises');
const {createHash} = require('node:crypto');
const {batchWriter} = require('./firebird-catalog-export-stream.cjs');

(async () => {
  const rows = 135000;
  const sample = "INSERT INTO T VALUES ('" + '0123456789'.repeat(800) + "');";
  const interval = 500;
  const fp = createHash('sha256');
  let size=0, inserts=0, commits=0, maxRSS=process.memoryUsage().rss;
  const wire = new PassThrough({highWaterMark:65536});
  const done = pipeline(wire, new Writable({
    write(chunk, _, cb) {
      size += chunk.length;
      fp.update(chunk);
      if (chunk[0] === 73) inserts++;
      if (chunk[0] === 67) commits++;
      maxRSS = Math.max(maxRSS, process.memoryUsage().rss);
      cb();
    },
  }));
  const writer = batchWriter(async chunk => {
    if (!wire.write(chunk)) await once(wire,'drain');
  },interval);
  for(let i=0; i<rows; i++) await writer.row(sample);
  await writer.finish();
  wire.end();
  await done;
  assert.equal(inserts, rows);
  assert.equal(commits, rows/interval);
  assert.equal(size, rows*(sample.length+1)+commits*'COMMIT WORK;\n'.length);
  assert(size > 1024**3);
  console.log({ bytes:size, inserts, commits, maxRSSMiB:Math.ceil(maxRSS/1024**2), sha256:fp.digest('hex') });
})().catch(error => { console.error(error); process.exitCode=1; });

