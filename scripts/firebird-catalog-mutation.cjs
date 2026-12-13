'use strict';

const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const { StatementType } = require('node-firebird-driver');
const { TransactionImpl } = require('node-firebird-driver-native/dist/lib/transaction');
const { createTpb } = require('node-firebird-driver-native/dist/lib/fb-util');
const { readQuery, utf8Message, verifyObject } = require('./firebird-catalog.cjs');
const { sqlIdentifier: quote, relationFields, previewValue, comparable, tableField } = require('./firebird-catalog-objects.cjs');

function failure(workerCode) {
  return Object.assign(new Error('Firebird mutation failed'), { workerCode });
}

function classify(error, committing) {
  if (error.schemaIssue) return 31;
  if (error.workerCode) return error.workerCode;
  const message = String(error.message);
  if (/permission|privilege|not granted|not authorized|access denied|not the owner|administrator|read.only database/i.test(message)) return 22;
  if (/deadlock|lock conflict|concurrent|object .*in use|update conflict|lock time-out/i.test(message)) return 21;
  if (/constraint|violation|duplicate|unique|dependenc|validation error|foreign key/i.test(message)) return 23;
  if (/conversion error|overflow|truncation|metadata update|invalid data type|malformed string/i.test(message)) return 24;
  return committing ? 25 : 24;
}

function identifier(value) {
  if (typeof value !== 'string' || !value || value.length > 63 || value !== value.trimEnd() ||
      !value.isWellFormed() || /[\x00-\x1f]/.test(value) || value === '__proto__') throw failure(20);
  return quote(value);
}

function bind(params, value) {
  // Use a text descriptor even for numeric targets. This avoids converting a
  // BIGINT or an exact decimal to a JS floating-point number during binding.
  if (value !== null && (typeof value !== 'string' || value.length > 8191 || value.includes('\0') || !value.isWellFormed())) throw failure(20);
  params.push(value);
  const size = value ? Array.from(value).length : 1;
  return `CAST(? AS VARCHAR(${size}) CHARACTER SET UTF8)`;
}

function prepareOperations(attachment, tx, charset) {
  const read = readQuery(attachment, tx);
  function check(sql, params) {
    // Native statement text is UTF-8. Do not let a different connection charset
    // reinterpret an identifier and accidentally target another object.
    if (/[^\x00-\x7f]/.test(sql) && !/^UTF8$/i.test(charset)) throw failure(27);
    if (Buffer.byteLength(sql) > 65000 || params.reduce((n, p) => n + 4 + (typeof p === 'string' ? p.length * 4 : 4), 0) > 65000) throw failure(20);
  }
  async function query(sql, params = [], limit) {
    check(sql, params);
    return read(sql, params, limit);
  }
  async function execute(sql, params = [], dataChange = false) {
    check(sql, params);
    const stmt = await attachment.prepare(tx, sql);
    try {
      await attachment.client.statusAction(status => utf8Message(stmt, 'in', status));
      await stmt.execute(tx, params);
      if (!dataChange) return 1;
      const count = await attachment.client.statusAction(status => stmt.statementHandle.getAffectedRecordsAsync(status));
      if (!Number.isSafeInteger(count) || count < 0) throw failure(24);
      return count;
    } finally { await stmt.dispose(); }
  }
  async function describe(sql) {
    check(sql, []);
    const stmt = await attachment.prepare(tx, sql);
    try {
      return await attachment.client.statusAction(async status => {
        // outMetadata is normalized by the driver (including INTEGER/BIGINT
        // both becoming DOUBLE). Compare the original server descriptors.
        const meta = await stmt.statementHandle.getOutputMetadataAsync(status);
        if (!meta) throw failure(20);
        try {
          if (!stmt.hasResultSet || stmt.inMetadata?.getCountSync(status)) throw failure(20);
          return Array.from({length:meta.getCountSync(status)},(_,i)=>({
            alias:meta.getAliasSync(status,i)?.trimEnd() ?? '',
            signature:[meta.getTypeSync(status,i),meta.getSubTypeSync(status,i),meta.getScaleSync(status,i),
              meta.getLengthSync(status,i),meta.getCharSetSync(status,i),meta.isNullableSync(status,i)],
          }));
        } finally { meta.releaseSync(); }
      });
    } finally { await stmt.dispose(); }
  }
  // Prepare the complete generated definition as a single DDL statement. No result
  // set is opened and no procedure is invoked, even when reviewing a selectable one.
  async function prepareDdl(sql) {
    check(sql, []);
    const stmt = await attachment.prepare(tx, sql);
    try {
      if (await stmt.type !== StatementType.DDL || stmt.hasResultSet ||
          await attachment.client.statusAction(status => stmt.inMetadata?.getCountSync(status))) throw failure(24);
    } finally { await stmt.dispose(); }
  }
  return { query, execute, describe, prepareDdl };
}

async function rowChange({ query, execute }, table, fields, change) {
  const { op, values, original } = change;
  const relation = identifier(table);
  const byName = new Map(fields.map(field => [field.name, field]));
  const params = [];
  const names = [], assignments = [];
  if (op !== 'delete') {
    if (!values || typeof values !== 'object' || Array.isArray(values) || Object.keys(values).length > 128) throw failure(20);
    for (const [name, value] of Object.entries(values)) {
      const field = byName.get(name);
      if (!field || !tableField(field).editable || (op === 'update' && field.primary)) throw failure(20);
      names.push(identifier(name));
      assignments.push(bind(params, value));
    }
  }
  if (op === 'insert') {
    const action = names.length ? `(${names.join(', ')}) VALUES (${assignments.join(', ')})` : 'DEFAULT VALUES';
    const count = await execute(`INSERT INTO ${relation} ${action}`, params, true);
    if (count !== 1) throw failure(21);
    return count;
  }

  // Never accept a WHERE clause, a client-selected key, a partial projection
  // or an abbreviated preview. Build the key again from this snapshot.
  const primary = fields.filter(field => field.primary);
  if (!primary.length || !fields.every(comparable) || fields.length > 128 || !original ||
      Object.keys(original).length !== fields.length || fields.some(f => !Object.hasOwn(original, f.name))) throw failure(28);
  const keyValues = [];
  const where = primary.map(field => {
    const value = original[field.name];
    if (value == null) throw failure(28);
    return identifier(field.name) + ' = ' + bind(keyValues, value);
  }).join(' AND ');
  const { rows } = await query(`SELECT FIRST 2 ${fields.map(previewValue).join(', ')} FROM ${relation} WHERE ${where}`, keyValues, 2);
  if (rows.length !== 1) throw failure(21);
  for (let i = 0; i < fields.length; i++) {
    const current = rows[0][i];
    if (current != null && (Array.from(current).length > 512 || current.includes('\uFFFD'))) throw failure(28);
    if (current !== original[fields[i].name]) throw failure(21);
  }
  if (op === 'update' && !names.length) throw failure(20);
  const action = op === 'delete' ? 'DELETE FROM ' + relation :
    'UPDATE ' + relation + ' SET ' + names.map((name, i) => name + ' = ' + assignments[i]).join(', ');
  // SNAPSHOT + NO_WAIT rejects a concurrent update between our comparison and
  // this statement. The real PK predicate and affected count are both required.
  const count = await execute(action + ' WHERE ' + where, params.concat(keyValues), true);
  if (count !== 1) throw failure(21);
  return count;
}

async function activation({ query, execute }, table, change) {
  const trigger = ['trigger', 'triggers'].includes(change.op);
  const single = ['trigger', 'index'].includes(change.op);
  const type = trigger ? 'TRIGGER' : 'INDEX';
  if (typeof change.active !== 'boolean') throw failure(20);
  const sql = trigger
    ? `SELECT RDB$TRIGGER_NAME, RDB$TRIGGER_INACTIVE FROM RDB$TRIGGERS
        WHERE RDB$RELATION_NAME = ? AND COALESCE(RDB$SYSTEM_FLAG, 0) = 0`
    : `SELECT i.RDB$INDEX_NAME, i.RDB$INDEX_INACTIVE FROM RDB$INDICES i
        WHERE i.RDB$RELATION_NAME = ? AND COALESCE(i.RDB$SYSTEM_FLAG, 0) = 0
          AND NOT EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS c WHERE c.RDB$INDEX_NAME = i.RDB$INDEX_NAME)`;
  const { rows, truncated } = await query(sql + ' ORDER BY 1', [table], 4096);
  if (truncated) throw failure(20);
  const eligible = rows.filter(([name]) => !single || name.trimEnd() === change.name);
  if (single && eligible.length !== 1) throw failure(20);
  let affected = 0;
  for (const [name, inactive] of eligible) {
    if (Boolean(inactive) !== change.active) continue;
    await execute(`ALTER ${type} ${identifier(name.trimEnd())} ${change.active ? 'ACTIVE' : 'INACTIVE'}`);
    affected++;
  }
  return affected;
}

function varchar(length) {
  if (!Number.isInteger(length) || length < 1 || length > 8191) throw failure(20);
  return `VARCHAR(${length})`;
}

async function apply(operations, { table, change }) {
  const { query, execute } = operations;
  const relation = identifier(table);
  await verifyObject(query, { kind: 'table', name: table });
  const { rows } = await query('SELECT RDB$RELATION_TYPE FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = ?', [table], 1);
  if (rows[0]?.[0] !== 0) throw failure(20); // No external files, views or session-local GTTs.
  const { op, name } = change;
  if (op === 'clear') return execute(`DELETE FROM ${relation}`, [], true);
  if (op === 'dropTable') return execute(`DROP TABLE ${relation}`);
  if (['trigger', 'index', 'triggers', 'indexes'].includes(op)) return activation(operations, table, change);
  const fields = await relationFields(query, table);
  if (['insert', 'update', 'delete'].includes(op)) return rowChange(operations, table, fields, change);
  function get(column) {
    const field = fields.find(f => f.name === column);
    if (!field) throw failure(17);
    return field;
  }
  const target = identifier(name);
  if (op === 'createView' || op === 'createProcedure') {
    const list = change.columns;
    if (!Array.isArray(list) || !list.length || list.length > 128 || new Set(list).size !== list.length) throw failure(20);
    const selected = list.map(col => identifier(get(col).name));
    const source = `SELECT ${selected.map(col => 'SRC.' + col).join(', ')} FROM ${relation} SRC`;
    if (op === 'createView') return execute(`CREATE VIEW ${target} AS ${source}`);
    if (list.some(col => get(col).dimensions)) throw failure(20);
    const output = selected.map(col => `${col} TYPE OF COLUMN ${relation}.${col}`).join(', ');
    const into = selected.map(col => ':' + col).join(', ');
    return execute(`CREATE PROCEDURE ${target} RETURNS (${output}) AS BEGIN FOR ${source} INTO ${into} DO SUSPEND; END`);
  }
  const alter = 'ALTER TABLE ' + relation;
  if (op === 'addColumn') {
    if (fields.some(f => f.name === name)) throw failure(20);
    const type = change.type === 'VARCHAR' ? varchar(change.length) : change.type;
    if (change.type !== 'VARCHAR' && !['INTEGER', 'BIGINT', 'DATE', 'TIMESTAMP', 'BOOLEAN'].includes(type)) throw failure(20);
    return execute(`${alter} ADD ${target} ${type}`);
  }
  const field = get(name);
  if (op === 'renameColumn') {
    if (fields.some(f => f.name === change.to)) throw failure(20);
    return execute(`${alter} ALTER COLUMN ${target} TO ${identifier(change.to)}`);
  }
  if (op === 'dropColumn') return execute(`${alter} DROP ${target}`);
  if (op === 'resizeColumn') {
    if (field.code !== 37 || field.dimensions || field.calculated || !field.domain.startsWith('RDB$') ||
        change.length <= field.length || !field.charset) throw failure(20);
    return execute(`${alter} ALTER COLUMN ${target} TYPE ${varchar(change.length)} CHARACTER SET ${identifier(field.charset)}`);
  }
  throw failure(20);
}

// The driver's public options omit RESERVING. Append exactly one ibase.h
// reservation to its normal TPB, retaining startTransaction's lifecycle tracking.
class MutationAttachment extends AttachmentImpl {
  async internalStartTransaction(options) {
    if (!options?.reservedTable) return super.internalStartTransaction(options);
    const lockWrite = 11, protectedMode = 4;
    const name = options.reservedTable;
    const tpb = Buffer.concat([createTpb(options), Buffer.from([lockWrite, name.length]), name, Buffer.from([protectedMode])]);
    const tx = new TransactionImpl(this);
    tx.transactionHandle = await this.client.statusAction(status =>
      this.attachmentHandle.startTransactionAsync(status, tpb.length, tpb));
    return tx;
  }
}

async function autoReservation(attachment, request, charset) {
  if (request.schema !== true || request.draft?.kind !== 'table' ||
      !request.draft.changes.some(edit => edit.auto)) return undefined;
  const { table } = request;
  identifier(table);
  if (/[^\x00-\x7f]/.test(table) && !/^UTF8$/i.test(charset)) throw failure(27);
  // Bind the target to a real, non-system, persistent table. Never pass SQL,
  // a view, or a client-provided list of reservations to the native API.
  const check = await attachment.startTransaction({ accessMode: 'READ_ONLY', isolation: 'SNAPSHOT', waitMode: 'NO_WAIT' });
  try {
    const { query } = prepareOperations(attachment, check, charset);
    const { rows, truncated } = await query(
      'SELECT RDB$RELATION_NAME FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = ? ' +
      'AND COALESCE(RDB$SYSTEM_FLAG, 0) = 0 AND RDB$RELATION_TYPE = 0 AND RDB$VIEW_BLR IS NULL', [table], 1);
    const name = rows[0]?.[0]?.trimEnd();
    if (truncated || name !== table || name.includes('\uFFFD')) throw failure(21);
    const bytes = Buffer.from(name, 'utf8');
    if (bytes.length > 255) throw failure(20);
    return bytes;
  } finally {
    await check.rollback();
  }
}

async function mutate(client, handle, request, charset, authorize) {
  const attachment = new MutationAttachment(client);
  attachment.attachmentHandle = handle;
  let tx;
  let committing = false;
  try {
    // Acquire the protected write reservation before the fresh schema proof
    // and MAX(id). Keep it through authorization and commit, or fail NO_WAIT.
    const reservedTable = await autoReservation(attachment, request, charset);
    tx = await attachment.startTransaction({ accessMode: 'READ_WRITE', isolation: 'SNAPSHOT', waitMode: 'NO_WAIT', reservedTable });
    const operations = prepareOperations(attachment, tx, charset);
    const affected = request.procedureDefinition === true
      ? await require('./firebird-catalog-procedure.cjs').applyProcedure(operations, request)
      : request.viewDefinition === true
      ? await require('./firebird-catalog-view.cjs').applyView(operations, request)
      : request.schema === true
      ? await require('./firebird-catalog-schema.cjs').applySchema(operations, request)
      : await apply(operations, request);
    if (!await authorize()) throw failure(26);
    committing = true;
    await tx.commit();
    return { affected };
  } catch (error) {
    try { await tx?.rollback(); } catch { /* The outer probe also detaches this handle. */ }
    throw failure(classify(error, committing));
  }
}

module.exports = { mutate, prepareOperations };
