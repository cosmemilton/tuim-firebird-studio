import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { FirebirdMonitor } from '../src/lib/firebird-catalog';

type Query = (sql: string, params: unknown[], limit: number) => Promise<{ rows: unknown[][]; truncated: boolean }>;
const { readMonitor } = require('../scripts/firebird-catalog.cjs') as {
  readMonitor: (query: Query) => Promise<FirebirdMonitor>;
};

test('monitor conta só outras conexões visíveis e todas as transações delas em uma única coleta', async t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let connections = '(23)';
  let transactions = '(23,101), (23,102)';
  let calls = 0;
  const query: Query = async (sql, params, limit) => {
    calls++;
    assert.deepEqual(params, []);
    assert.equal(limit, 1);
    // Read-only fixture: emulate both virtual tables without writing to them.
    const fixture = `WITH MON$ATTACHMENTS(MON$ATTACHMENT_ID) AS (VALUES ${connections}),
      MON$TRANSACTIONS(MON$ATTACHMENT_ID, MON$TRANSACTION_ID) AS (VALUES ${transactions})`;
    const stmt = db.prepare(fixture + ' ' + sql.replaceAll('CURRENT_CONNECTION', '23').replaceAll('CURRENT_TRANSACTION', '101'));
    return { rows:stmt.all().map(row => Object.values(row)), truncated:false };
  };
  const empty = await readMonitor(query);
  assert.equal(calls, 1);
  assert.deepEqual(empty, { attachments:0, transactions:0, collectedAt:new Date(empty.collectedAt).toISOString() });

  connections += ', (31), (32)';
  transactions += ', (31,201), (31,202), (31,203)';
  const busy = await readMonitor(query);
  assert.equal(calls, 2);
  assert.deepEqual(busy, { attachments:2, transactions:3, collectedAt:new Date(busy.collectedAt).toISOString() });

  transactions = '(23,102)';
  await assert.rejects(readMonitor(query), { workerCode:29 });
  transactions = '(23,101)';
  connections = '(31), (32)';
  await assert.rejects(readMonitor(query), { workerCode:29 });
});

test('monitor rejeita totais incompletos ou inválidos e não expõe mensagens nativas', async () => {
  for (const rows of [
    [], [[0,0,1]], [[0,0,1,1],[0,0,1,1]], [[null,0,1,1]], [[0,1.5,1,1]], [[-1,1,1,1]],
    [[0,Number.MAX_SAFE_INTEGER+1,1,1]], [[0,0,0,0]], [[1,0,1,2]], [[0,0,1,1,'extra']],
  ]) {
    await assert.rejects(readMonitor(async () => ({ rows, truncated:false })), { workerCode:29 });
  }
  await assert.rejects(readMonitor(async () => ({ rows:[[0,0,1,1]], truncated:true })), { workerCode:29 });
  await assert.rejects(readMonitor(async () => { throw new Error('permission denied: private/client.fdb'); }),
    (error: Error & { workerCode?: number }) => {
      assert.equal(error.workerCode, 29);
      assert.equal(error.cause, undefined);
      assert.doesNotMatch(error.message, /private|client|fdb/i);
      return true;
    });
});
