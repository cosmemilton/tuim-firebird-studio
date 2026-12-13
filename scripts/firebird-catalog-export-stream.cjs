'use strict';

const { once } = require('node:events');
const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const { readQuery, verifyObject, utf8Message } = require('./firebird-catalog.cjs');
const { relationFields, sqlIdentifier } = require('./firebird-catalog-objects.cjs');
const { probe } = require('./firebird-probe.cjs');

const failure = workerCode => Object.assign(new Error('Export failed'), { workerCode });
const safeComment = name => name.replace(/[\r\n\u0085\u2028\u2029\0]+/g, ' ');
const stringLiteral = value => "'" + value.replaceAll("'", "''") + "'";
const numeric = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
const supported = new Set([7, 8, 10, 12, 13, 14, 16, 23, 24, 25, 26, 27, 28, 29, 35, 37, 40, 261]);
const numericCodes = new Set([7, 8, 10, 16, 24, 25, 26, 27]);

function supportsLiteral(field) {
  return !field.dimensions && supported.has(field.code) && (field.code !== 261 || !field.sub || field.sub === 1);
}

function projection(field) {
  const id = sqlIdentifier(field.name);
  if (!supportsLiteral(field)) {
    return 'CASE WHEN ' + id + ' IS NULL THEN CAST(NULL AS SMALLINT) ELSE 1 END';
  }
  if (field.code === 261) {
    return field.sub === 1 ? 'CAST(' + id + ' AS BLOB SUB_TYPE TEXT CHARACTER SET UTF8)' : id;
  }
  if ([14, 37, 40].includes(field.code)) {
    // Preserve the full original value. Do not use the grid's SUBSTRING preview.
    return id;
  }
  return 'TRIM(CAST(' + id + ' AS VARCHAR(128) CHARACTER SET UTF8))';
}

async function blobLiteral(attachment, tx, value, text) {
  const blob = await attachment.openBlob(tx, value);
  try {
    const buffer = Buffer.allocUnsafe(8192);
    const chunks = [];
    let total = 0;
    let read;
    // A giant file can contain many BLOBs, but cap individual SQL statements
    // conservatively rather than emitting an unimportable giant literal.
    while ((read = await blob.read(buffer)) >= 0) {
      if (!read) continue;
      total += read;
      if (total > 128 * 1024) throw failure(33);
      chunks.push(Buffer.from(buffer.subarray(0, read)));
    }
    const bytes = Buffer.concat(chunks, total);
    if (!text) {
      const pieces = [];
      for (let i=0;i<bytes.length;i+=8192) pieces.push("CAST(x'" + bytes.subarray(i,i+8192).toString('hex') + "' AS BLOB SUB_TYPE 0)");
      return pieces.length ? '(' + pieces.join(' || ') + ')' : "CAST('' AS BLOB SUB_TYPE 0)";
    }
    const content = new TextDecoder('utf-8', { fatal:true, ignoreBOM:true }).decode(bytes);
    const pieces = [''];
    for (const ch of content) {
      let index = pieces.length - 1;
      // Hex literals avoid quoting issues (including NUL and newlines).
      const hex = Buffer.from(ch).toString('hex');
      if (pieces[index].length + hex.length > 16384) { pieces.push(''); index++; }
      pieces[index] += hex;
    }
    return '(' + pieces.map(hex => hex ? "CAST(_UTF8 x'" + hex + "' AS BLOB SUB_TYPE TEXT CHARACTER SET UTF8)"
      : "CAST('' AS BLOB SUB_TYPE TEXT CHARACTER SET UTF8)").join(' || ') + ')';
  } finally { await blob.close(); }
}

async function literal(attachment, tx, field, value) {
  if (value === null) return 'NULL';
  if (!supportsLiteral(field)) throw failure(33);
  if (field.code === 261) return blobLiteral(attachment, tx, value, field.sub === 1);
  if (field.charset === 'OCTETS') {
    if (!(value instanceof Uint8Array)) throw failure(33);
    return value.length ? "x'" + Buffer.from(value).toString('hex') + "'" : "''";
  }
  if (typeof value !== 'string' || !value.isWellFormed() || value.includes('\uFFFD')) throw failure(33);
  if (numericCodes.has(field.code)) {
    if (!numeric.test(value)) throw failure(33);
    return value;
  }
  if (field.code === 23) {
    if (!/^(true|false)$/i.test(value)) throw failure(33);
    return value.toUpperCase();
  }
  if (value.includes('\0')) return "_UTF8 x'" + Buffer.from(value).toString('hex') + "'";
  return stringLiteral(value);
}

function batchWriter(write, commitEvery) {
  let inserts = 0;
  return {
    async row(sql) {
      await write(sql + '\n');
      if (++inserts === commitEvery) {
        await write('COMMIT WORK;\n');
        inserts = 0;
      }
    },
    async finish() {
      if (commitEvery && inserts) await write('COMMIT WORK;\n');
    },
  };
}

// Both passes use exactly the same SELECT in one snapshot. Only the validated
// names survive the first pass, keeping memory bounded across many tables.
async function tableProjection(query, name, asciiOnly = false) {
  const fields = await relationFields(query, name);
  const selected = fields.filter(field => !field.calculated && field.identity !== 0);
  if (asciiOnly && selected.some(field => /[^\x00-\x7F]/.test(field.name))) throw failure(27);
  const projected = selected.length ? selected.map(projection).join(', ') : '1';
  return { fields, selected, sql: 'SELECT ' + projected + ' FROM ' + sqlIdentifier(name) };
}

async function validateTables({ attachment, tx, query, options }, checking) {
  const tables = [];
  for (const name of options.tables) {
    checking();
    await verifyObject(query, { kind:'table', name });
    const asciiOnly = options.charset.toUpperCase() !== 'UTF8';
    if (asciiOnly && /[^\x00-\x7F]/.test(name)) throw failure(27);
    const { sql } = await tableProjection(query, name, asciiOnly);
    const stmt = await attachment.prepare(tx, sql);
    await stmt.dispose();
    tables.push(name);
  }
  return tables;
}

function insertFormatter({ attachment, tx }, name, selected) {
  const prefix = 'INSERT INTO ' + sqlIdentifier(name);
  if (!selected.length) return () => prefix + ' DEFAULT VALUES;';
  const ids = selected.map(field => sqlIdentifier(field.name));
  const valuePrefix = prefix + ' (' + ids.join(', ') + ') VALUES (';
  const prefixBytes = Buffer.byteLength(valuePrefix);
  return async row => {
    const values = [];
    let bytes = prefixBytes;
    for (let index = 0; index < selected.length; index++) {
      const value = await literal(attachment, tx, selected[index], row[index]);
      bytes += Buffer.byteLength(value);
      if (bytes > 1024 * 1024) throw failure(33);
      values.push(value);
    }
    return valuePrefix + values.join(', ') + ');';
  };
}

async function streamRows({ tx, options, batch, write }, stmt, format) {
  const cursor = await stmt.executeQuery(tx, []);
  let count = 0;
  try {
    while (!options.first || count < options.first) {
      const fetchSize = Math.min(32, options.first ? options.first - count : 32);
      const rows = await cursor.fetch({ fetchSize });
      if (!rows.length) break;
      for (const row of rows) {
        await batch.row(await format(row));
        count++;
      }
    }
    if (options.first && count === options.first && (await cursor.fetch({fetchSize:1})).length) {
      await write('-- Limite aplicado: ha mais registros nesta tabela.\n');
    }
    return count;
  } finally { await cursor.close(); }
}

async function exportTable(context, name) {
  const { client, attachment, tx, query, write } = context;
  const { fields, selected, sql } = await tableProjection(query, name);
  const format = insertFormatter(context, name, selected);
  await write('\n-- Dados: ' + safeComment(name) + '\n');
  if (fields.some(field => field.identity === 0)) await write('-- Identidade GENERATED ALWAYS omitida; revise os relacionamentos e os triggers.\n');
  if (fields.some(field => field.identity === 1)) await write('-- Identidade BY DEFAULT preservada; ajuste a sequencia no destino.\n');
  const stmt = await attachment.prepare(tx, sql);
  let count;
  try {
    await client.statusAction(status => utf8Message(stmt, 'out', status));
    count = await streamRows(context, stmt, format);
  } finally { await stmt.dispose(); }
  await write('-- ' + count + ' registro(s) desta tabela.\n');
}

async function exportRows(client, handle, options, write, ready, checking = () => {}) {
  const attachment = new AttachmentImpl(client);
  attachment.attachmentHandle = handle;
  const tx = await attachment.startTransaction({ accessMode:'READ_ONLY', isolation:'SNAPSHOT', waitMode:'NO_WAIT' });
  try {
    const query = readQuery(attachment, tx);
    if ((await query('SELECT MON$SQL_DIALECT FROM MON$DATABASE', [], 1)).rows[0]?.[0] !== 3) throw failure(30);
    const batch = batchWriter(write, options.commitEvery);
    const context = { client, attachment, tx, query, options, write, batch };
    const tables = await validateTables(context, checking);
    await ready();
    for (const name of tables) await exportTable(context, name);
    await batch.finish();
  } catch (error) {
    if (error.workerCode) throw error;
    throw failure(/no permission|permission denied|not granted/i.test(String(error?.message)) ? 16 : 18);
  } finally { await tx.rollback(); }
}

if (require.main === module && process.send) {
  let pending = '';
  let closing = false;
  const write = async chunk => {
    pending += chunk;
    if (pending.length < 32 * 1024) return;
    const data = pending;
    pending = '';
    if (!process.stdout.write(data)) await once(process.stdout, 'drain');
  };
  process.once('disconnect', () => { if (!closing) process.exit(15); });
  process.stdout.on('error', () => process.exit(15));
  process.once('message', async options => {
    try {
      // A second read attachment uses UTF8 because Firebird returns text BLOBs in the attachment charset.
      const exportOptions = { ...options, charset:'UTF8' };
      process.exitCode = await probe(exportOptions, undefined, async (client, attachment) => {
        await exportRows(client, attachment, exportOptions, write, () =>
          new Promise((resolve,reject) => process.send('ready', error => error ? reject(error) : resolve())), () => process.send('checking'));
        if (pending && !process.stdout.write(pending)) await once(process.stdout, 'drain');
      });
    } catch { process.exitCode = 15; }
    closing = true;
    if (process.connected) process.disconnect();
  });
}

module.exports = { batchWriter, literal, exportRows };

