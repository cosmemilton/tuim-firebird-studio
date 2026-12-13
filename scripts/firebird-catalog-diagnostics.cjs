'use strict';

// The wrapper exposes a prepared statement but not its plan. Keep the single
// dependency on its native IStatement isolated, optional and lifetime-bound.
async function getPlan(client, statement) {
  const handle = statement.statementHandle;
  if (typeof handle?.getPlanAsync !== 'function') return null;
  async function text(detailed) {
    try {
      const value = await client.statusAction(status => handle.getPlanAsync(status, detailed));
      if (typeof value !== 'string' || value.length > 65536 || /[\0\uFFFD]/.test(value)) return null;
      return value.trim() ? value.trimEnd().replace(/^\s*\n/, '') : null;
    } catch { return null; }
  }
  const detailed = await text(true);
  const classic = await text(false);
  return detailed || classic ? { detailed, classic } : null;
}

// The private worker holds exactly the query transaction and the short-lived
// observer. Only count the former, so database triggers on the observer's
// START or ROLLBACK cannot pollute the sample. Retain a witness for an empty
// baseline. If more than one transaction qualifies, reject the snapshot.
const counters = `SELECT a.MON$TRANSACTION_ID, t.MON$TABLE_NAME, r.MON$RECORD_SEQ_READS, r.MON$RECORD_IDX_READS
  FROM MON$TRANSACTIONS a
  LEFT JOIN (MON$TABLE_STATS t JOIN RDB$RELATIONS rel
    ON rel.RDB$RELATION_NAME=t.MON$TABLE_NAME AND COALESCE(rel.RDB$SYSTEM_FLAG,0)=0)
    ON t.MON$STAT_ID=a.MON$STAT_ID AND t.MON$STAT_GROUP=2
  LEFT JOIN MON$RECORD_STATS r ON r.MON$STAT_ID=t.MON$RECORD_STAT_ID AND r.MON$STAT_GROUP=2
  WHERE a.MON$ATTACHMENT_ID=CURRENT_CONNECTION AND a.MON$TRANSACTION_ID<>CURRENT_TRANSACTION`;

function count(value) {
  const n = typeof value === 'bigint' ? Number(value) : value;
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

async function snapshot(attachment, readQuery) {
  try {
    // MON$ is frozen at the first monitoring read per transaction in FB3.
    const tx = await attachment.startTransaction({ accessMode:'READ_ONLY', isolation:'SNAPSHOT', waitMode:'NO_WAIT' });
    try {
      const { rows, truncated } = await readQuery(attachment, tx)(counters, [], 1024);
      if (truncated || !rows.length) return null;
      const id = count(rows[0][0]);
      if (id === null) return null;
      const tables = new Map();
      for (const [owner, raw, seq, idx] of rows) {
        if (count(owner) !== id) return null;
        if (raw === null && seq === null && idx === null && rows.length === 1) continue;
        const name = typeof raw === 'string' && raw.trimEnd();
        const sequential = count(seq), indexed = count(idx);
        if (!name || name.includes('\uFFFD') || tables.has(name) || sequential === null || indexed === null) return null;
        tables.set(name, { sequential, indexed });
      }
      return { id, tables };
    } finally { await tx.rollback(); }
  } catch { return null; }
}

function changes(before, after) {
  if (!before || !after || before.id !== after.id) return null;
  for (const name of before.tables.keys()) if (!after.tables.has(name)) return null;
  const reads = [];
  for (const [table, now] of after.tables) {
    // A new row in an otherwise complete snapshot is the first activity on
    // that table in this transaction. Both counters must be present.
    const prior = before.tables.get(table);
    const sequential = prior ? now.sequential - prior.sequential : now.sequential;
    const indexed = prior ? now.indexed - prior.indexed : now.indexed;
    if (sequential < 0 || indexed < 0) return null;
    if (sequential || indexed) reads.push({ table, sequential, indexed });
  }
  return reads.length ? reads.sort((a, b) => b.sequential + b.indexed - a.sequential - a.indexed) : null;
}

async function diagnose({ attachment, statement, mode, indirect, limit, readQuery, execute }) {
  // The dynamic UTF-8 fallback is an EXECUTE BLOCK. Its outer plan does not
  // describe the provided SELECT, which only exists when the block executes.
  const plan = indirect ? null : await getPlan(attachment.client, statement);
  if (mode === 'prepare') return { diagnostics: { plan, performance:null } };
  if (mode !== 'execute') throw new Error('Invalid diagnostic mode');
  const start = await snapshot(attachment, readQuery);
  const began = performance.now();
  const data = await execute();
  const durationMs = performance.now() - began;
  const end = start ? await snapshot(attachment, readQuery) : null;
  return { ...data, diagnostics: { plan, performance: {
    durationMs, rows:data.rows.length, limit, truncated:data.truncated, reads:changes(start, end),
  } } };
}

module.exports = { diagnose };
