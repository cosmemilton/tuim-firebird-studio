'use strict';

const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const fb = require('node-firebird-driver-native/dist/lib/fb-util');
const { readObjectDetail, relationFields, sqlIdentifier, previewValue, comparable, tableField } = require('./firebird-catalog-objects.cjs');
const { readMetadata } = require('./firebird-catalog-metadata.cjs');
const { addRelations } = require('./firebird-catalog-relations.cjs');
const { diagnose } = require('./firebird-catalog-diagnostics.cjs');
const utf8CharsetId = 4;

// Only these fixed catalog relations and predicates can supply an object to a generated SELECT.
const types = {
  table: ['RDB$RELATIONS', 'RDB$RELATION_NAME', 'AND RDB$VIEW_BLR IS NULL'],
  view: ['RDB$RELATIONS', 'RDB$RELATION_NAME', 'AND RDB$VIEW_BLR IS NOT NULL'],
  procedure: ['RDB$PROCEDURES', 'RDB$PROCEDURE_NAME', 'AND RDB$PACKAGE_NAME IS NULL'],
  trigger: ['RDB$TRIGGERS', 'RDB$TRIGGER_NAME', ''],
  function: ['RDB$FUNCTIONS', 'RDB$FUNCTION_NAME', 'AND RDB$PACKAGE_NAME IS NULL'],
  sequence: ['RDB$GENERATORS', 'RDB$GENERATOR_NAME', ''],
  domain: ['RDB$FIELDS', 'RDB$FIELD_NAME', "AND RDB$FIELD_NAME NOT STARTING WITH 'RDB$'"],
  exception: ['RDB$EXCEPTIONS', 'RDB$EXCEPTION_NAME', ''],
  index: ['RDB$INDICES', 'RDB$INDEX_NAME', ''],
  role: ['RDB$ROLES', 'RDB$ROLE_NAME', ''],
};

function failure(code) { return Object.assign(new Error('Catalog operation failed'), { workerCode: code }); }

// The driver decodes strings as UTF-8. Request UTF-8 message descriptors explicitly even
// when the *connection* charset is WIN1252, for both bound identifiers and returned values.
function utf8Message(statement, direction, status) {
  const key = direction + 'Metadata';
  const original = statement[key];
  if (!original) return;
  const builder = original.getBuilderSync(status);
  try {
    let changed = false;
    for (let i = 0; i < original.getCountSync(status); i++) {
      const charset = original.getCharSetSync(status, i);
      if (original.getTypeSync(status, i) !== fb.sqlTypes.SQL_VARYING || charset === fb.charSets.octets || charset === utf8CharsetId) continue;
      builder.setCharSetSync(status, i, utf8CharsetId);
      builder.setLengthSync(status, i, Math.min(32765, original.getLengthSync(status, i) * 4));
      changed = true;
    }
    if (!changed) return;
    const metadata = builder.getMetadataSync(status);
    statement[key] = metadata;
    original.releaseSync();
    const descriptors = fb.createDescriptors(status, metadata);
    statement[direction + 'Buffer'] = new Uint8Array(metadata.getMessageLengthSync(status));
    if (direction === 'in') statement.dataWriter = fb.createDataWriter(descriptors);
    else statement.dataReader = fb.createDataReader(descriptors);
  } finally { builder.releaseSync(); }
}

function readQuery(attachment, tx) {
  return async (sql, params = [], limit = 1000, mode) => {
    const stmt = await attachment.prepare(tx, sql);
    try {
      await attachment.client.statusAction(status => {
        utf8Message(stmt, 'in', status);
        utf8Message(stmt, 'out', status);
      });
      const columns = await stmt.columnLabels;
      async function execute() {
        const cursor = await stmt.executeQuery(tx, params);
        try {
          const rows = [];
          while (rows.length <= limit) {
            const batch = await cursor.fetch({ fetchSize: Math.min(128, limit + 1 - rows.length) });
            if (!batch.length) break;
            rows.push(...batch);
          }
          return { columns, rows: rows.slice(0, limit), truncated: rows.length > limit };
        } finally { await cursor.close(); }
      }
      if (!mode) return await execute();
      return await diagnose({ attachment, statement:stmt, mode, indirect:sql.startsWith('EXECUTE BLOCK '), limit, readQuery, execute });
    } finally { await stmt.dispose(); }
  };
}

function kindQuery(kind) {
  if (!Object.hasOwn(types, kind)) throw failure(17);
  const [relation, name, predicate] = types[kind];
  return { name, from: ' FROM ' + relation + ' WHERE COALESCE(RDB$SYSTEM_FLAG, 0) = 0 ' + predicate };
}

// One statement over the entire catalog, including objects beyond the tree's
// first page. CONTAINING treats '%' and '_' literally, unlike LIKE.
async function searchMetadata(query, term) {
  const value = typeof term === 'string' ? term.trim() : '';
  if (!value || !value.isWellFormed() || value.includes('\0') || Array.from(value).length > 63) throw failure(19);
  const limit = 50;
  const kinds = Object.keys(types);
  const sources = kinds.map((kind, number) => {
    const { name, from } = kindQuery(kind);
    return `SELECT ${number} AS KIND_ID, ${name} AS OBJ_NAME, CAST(NULL AS VARCHAR(63) CHARACTER SET UTF8) AS COL_NAME${from}`;
  });
  sources.push(`SELECT CASE WHEN r.RDB$VIEW_BLR IS NULL THEN ${kinds.indexOf('table')} ELSE ${kinds.indexOf('view')} END,
    r.RDB$RELATION_NAME, f.RDB$FIELD_NAME
    FROM RDB$RELATION_FIELDS f JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = f.RDB$RELATION_NAME
    WHERE COALESCE(r.RDB$SYSTEM_FLAG, 0) = 0 AND COALESCE(f.RDB$SYSTEM_FLAG, 0) = 0`);
  const target = 'UPPER(COALESCE(h.COL_NAME, h.OBJ_NAME))';
  const sql = `SELECT FIRST ${limit + 1} h.KIND_ID, h.OBJ_NAME, h.COL_NAME
    FROM (${sources.join('\nUNION ALL\n')}) h
    CROSS JOIN (SELECT UPPER(CAST(? AS VARCHAR(63) CHARACTER SET UTF8)) AS NEEDLE FROM RDB$DATABASE) q
    WHERE ${target} CONTAINING q.NEEDLE
    ORDER BY CASE WHEN ${target} = q.NEEDLE THEN 0 WHEN ${target} STARTING WITH q.NEEDLE THEN 1 ELSE 2 END,
      CASE WHEN h.COL_NAME IS NULL THEN 0 ELSE 1 END, h.KIND_ID, h.OBJ_NAME, h.COL_NAME`;
  const { rows, truncated } = await query(sql, [value], limit);
  const hits = rows.map(([kind, name, column]) => ({
    kind: kinds[kind], name: name.trimEnd(), column: column == null ? null : column.trimEnd(),
  }));
  return { hits, truncated };
}

async function databaseCatalog(query) {
  const [info] = (await query("SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION'), RDB$CHARACTER_SET_NAME FROM RDB$DATABASE")).rows;
  const [header] = (await query('SELECT MON$ODS_MAJOR, MON$ODS_MINOR, MON$PAGE_SIZE, MON$PAGES, MON$SQL_DIALECT FROM MON$DATABASE')).rows;
  const pageSize = header?.[2] ?? null;
  const pages = header?.[3] ?? null;
  const metadata = {
    version: info?.[0]?.trim() ?? null, charset: info?.[1]?.trim() ?? null,
    ods: header?.[0] == null || header[1] == null ? null : header[0] + '.' + header[1],
    pageSize, pages, allocatedBytes: pages == null || pageSize == null ? null : pages * pageSize, dialect: header?.[4] ?? null,
  };
  const groups = [];
  for (const kind of Object.keys(types)) {
    const { name, from } = kindQuery(kind);
    const { rows } = await query('SELECT FIRST 1000 ' + name + ', COUNT(*) OVER()' + from + ' ORDER BY ' + name);
    groups.push({ kind, count: rows[0]?.[1] ?? 0, names: rows.map(row => row[0].trimEnd()) });
  }
  return { metadata, groups };
}

async function verifyObject(query, object) {
  const { name, from } = kindQuery(object.kind);
  const found = await query('SELECT ' + name + from + ' AND ' + name + ' = ?', [object.name], 1);
  if (!found.rows.length || found.rows[0][0].trimEnd() !== object.name) throw failure(17);
}

function exportField(field) {
  return { ...tableField(field), type: field.type + (field.dimensions ? ' [Array]' : ''),
    charset: field.charset, collation: field.collation };
}

async function readExportTarget(query, name) {
  await verifyObject(query, { kind: 'table', name });
  const dialect = await query('SELECT MON$SQL_DIALECT FROM MON$DATABASE', [], 1);
  if (dialect.rows[0]?.[0] !== 3) throw failure(30);
  const fields = (await relationFields(query, name)).map(exportField);
  if (!fields.length) throw failure(17);
  // Only declared, active UNIQUE constraints. A partial or expression index
  // cannot establish that the generated WHERE identifies a single record.
  const keys = await query(
    'SELECT i.RDB$INDEX_NAME, i.RDB$SEGMENT_COUNT, s.RDB$FIELD_POSITION, s.RDB$FIELD_NAME ' +
    'FROM RDB$RELATION_CONSTRAINTS c JOIN RDB$INDICES i ON i.RDB$INDEX_NAME=c.RDB$INDEX_NAME ' +
    'JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME=i.RDB$INDEX_NAME ' +
    "WHERE c.RDB$RELATION_NAME=? AND c.RDB$CONSTRAINT_TYPE='UNIQUE' AND i.RDB$UNIQUE_FLAG=1 " +
    'AND COALESCE(i.RDB$INDEX_INACTIVE,0)=0 AND i.RDB$EXPRESSION_BLR IS NULL ' +
    'ORDER BY i.RDB$INDEX_NAME, s.RDB$FIELD_POSITION', [name], 4096);
  const uniqueKeys = [];
  if (!keys.truncated) {
    const groups = Map.groupBy(keys.rows, row => row[0]);
    for (const group of groups.values()) {
      if (group.every(([, count, position, column], index) =>
        group.length === count && index === position && typeof column === 'string')) {
        uniqueKeys.push(group.map(row => row[3].trimEnd()));
      }
    }
  }
  return { name, fields, uniqueKeys };
}

async function sampleRows(query, object, options = {}, diagnostics) {
  if (!['table', 'view'].includes(object.kind)) throw failure(17);
  const fields = await relationFields(query, object.name);
  const allowed = new Map(fields.map(field => [field.name, field]));
  function check(name) {
    if (!allowed.has(name)) throw failure(17);
    return allowed.get(name);
  }
  const explicit = options.columns;
  if ((!explicit && fields.length > 128) || (explicit && (explicit.length > 128 || !explicit.length))) throw failure(19);
  const selected = explicit ? explicit.map(check) : fields;
  if (!selected.length) throw failure(17);
  const limit = options.first ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw failure(19);
  const params = [];
  let sql = 'SELECT FIRST ' + (limit + 1) + ' ' + selected.map(previewValue).join(', ') + ' FROM ' + sqlIdentifier(object.name);
  const filters = options.matches || (options.where ? [options.where] : []);
  for (const [index, { column, value }] of filters.entries()) {
    const field = check(column);
    sql += (index ? ' AND ' : ' WHERE ') + sqlIdentifier(field.name);
    if (value === null) sql += ' IS NULL';
    else {
      // Bind as UTF-8 text without driver-side conversion of BIGINT/NUMERIC inputs to DOUBLE.
      sql += ' = CAST(? AS VARCHAR(2048) CHARACTER SET UTF8)';
      params.push(String(value));
    }
  }
  if (options.order) sql += ' ORDER BY ' + sqlIdentifier(check(options.order.column).name) + (options.order.descending ? ' DESC' : ' ASC');
  let data;
  if (/[^\x00-\x7F]/.test(sql)) {
    // The native add-on always encodes statement text as UTF-8, irrespective of
    // the attachment charset. Pass this *server-generated SELECT* as a typed
    // parameter so Firebird converts delimited Unicode identifiers itself.
    if (Array.from(sql).length > 8191) throw failure(19);
    const binds = params.map((_, i) => 'V_FILTER_' + i);
    const bind = binds.map(name => ', ' + name + ' VARCHAR(' + (options.matches ? 512 : 2048) + ') CHARACTER SET UTF8 = ?').join('');
    const names = selected.map((_, i) => 'C' + i);
    const outputs = names.map((name, i) => name + ' VARCHAR(' + ([14, 37, 40, 261].includes(selected[i].code) ? 513 : 128) + ') CHARACTER SET UTF8');
    const block = 'EXECUTE BLOCK (V_SELECT VARCHAR(8191) CHARACTER SET UTF8 = ?' + bind + ') RETURNS (' + outputs.join(', ') + ') AS BEGIN ' +
      'FOR EXECUTE STATEMENT (:V_SELECT)' + (binds.length ? ' (' + binds.map(n => ':' + n).join(', ') + ')' : '') + ' INTO ' + names.map(n => ':' + n).join(', ') + ' DO SUSPEND; END';
    data = await query(block, [sql, ...params], limit, diagnostics);
  } else data = await query(sql, params, limit, diagnostics);
  if (diagnostics === 'prepare') return data.diagnostics;
  const complete = object.kind === 'table' && fields.some(field => field.primary) && fields.every(comparable) &&
    selected.length === fields.length && new Set(selected).size === fields.length;
  const rowEditable = data.rows.map(row => complete && row.every(value => value == null ||
    (!String(value).includes('\uFFFD') && Array.from(String(value)).length <= 512)));
  return { columns: selected.map(field => field.name), sourceFields: selected.map(exportField), rowEditable, rows: data.rows.map(row => row.map(value => {
    if (value == null) return null;
    const chars = Array.from(String(value));
    return chars.length > 512 ? chars.slice(0, 512).join('') + '…' : String(value);
  })), truncated: data.truncated, limit, ...(data.diagnostics && { diagnostics:data.diagnostics }) };
}

// Aggregate the two MON$ sources separately in the same monitoring snapshot.
// A session may have several transactions or none. Only the two counts leave
// this worker, and zero is meaningful only if the sample could see itself.
async function readMonitor(query) {
  let sample;
  try {
    sample = await query(`
      SELECT a.others_count AS attachments_count, t.others_count AS transactions_count,
             a.self_count AS own_connection, t.self_count AS own_transaction
      FROM (
        SELECT COUNT(CASE WHEN MON$ATTACHMENT_ID <> CURRENT_CONNECTION THEN 1 END) AS others_count,
               COUNT(CASE WHEN MON$ATTACHMENT_ID = CURRENT_CONNECTION THEN 1 END) AS self_count
        FROM MON$ATTACHMENTS
      ) a CROSS JOIN (
        SELECT COUNT(CASE WHEN MON$ATTACHMENT_ID <> CURRENT_CONNECTION THEN 1 END) AS others_count,
               COUNT(CASE WHEN MON$ATTACHMENT_ID = CURRENT_CONNECTION
                           AND MON$TRANSACTION_ID = CURRENT_TRANSACTION THEN 1 END) AS self_count
        FROM MON$TRANSACTIONS
      ) t`, [], 1);
  } catch { throw failure(29); }
  const row = sample?.rows?.[0];
  if (sample?.truncated || sample?.rows?.length !== 1 || !Array.isArray(row) || row.length !== 4 ||
      row.some(value => !Number.isSafeInteger(value) || value < 0) || row[2] !== 1 || row[3] !== 1) {
    throw failure(29);
  }
  return { attachments:row[0], transactions:row[1], collectedAt:new Date().toISOString() };
}

async function readCatalogRequest(client, handle, request) {
  const attachment = new AttachmentImpl(client);
  attachment.attachmentHandle = handle;
  const tx = await attachment.startTransaction({ accessMode: 'READ_ONLY', isolation: 'SNAPSHOT', waitMode: 'NO_WAIT' });
  try {
    const query = readQuery(attachment, tx);
    let result;
    if (request.mode === 'catalog') result = await databaseCatalog(query);
    else if (request.mode === 'export-target') result = await readExportTarget(query, request.name);
    else if (request.mode === 'monitor') result = await readMonitor(query);
    else if (request.mode === 'search') result = await searchMetadata(query, request.term);
    else if (request.mode === 'metadata') {
      if (!Array.isArray(request.objects) || !request.objects.length || request.objects.length > 20) throw failure(19);
      result = await readMetadata(query, request.objects, verifyObject);
    }
    else if (request.mode === 'names') {
      const { name, from } = kindQuery(request.kind);
      const page = await query('SELECT FIRST 1001 ' + name + from + ' AND ' + name + ' > ? ORDER BY ' + name, [request.after]);
      result = { names: page.rows.map(row => row[0].trimEnd()), more: page.truncated };
    }
    else {
      await verifyObject(query, request.object);
      if (request.mode === 'object') result = await readObjectDetail(query, request.object);
      else if (request.mode === 'rows') result = await sampleRows(query, request.object, request.selection, request.diagnostics);
      else throw failure(17);
      if (request.mode === 'object' && ['table','view','procedure'].includes(request.object.kind)) {
        await addRelations(query, request.object, result, kindQuery);
      }
    }
    return limitCatalogResult(result);
  } catch (error) {
    if (error.workerCode) throw error;
    throw Object.assign(failure(/no permission|permission denied|not granted/i.test(String(error.message)) ? 16 : 18), { cause: error });
  } finally { await tx.rollback(); }
}

// Keep the existing payload ceiling. Optional measurements must never turn a
// previously deliverable grid into a failed request or shorten the sample.
function limitCatalogResult(result) {
  const fits = () => Buffer.byteLength(JSON.stringify(result)) <= 2 * 1024 * 1024;
  if (fits()) return result;
  if (result.diagnostics?.performance) {
    result.diagnostics.plan = null;
    if (fits()) return result;
    result.diagnostics.performance.reads = null;
    if (fits()) return result;
    delete result.diagnostics;
    if (fits()) return result;
  }
  throw failure(19);
}

module.exports = { readCatalogRequest, sampleRows, readQuery, verifyObject, utf8Message, searchMetadata, kindQuery, readMonitor, readExportTarget, limitCatalogResult };
