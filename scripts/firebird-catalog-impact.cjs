'use strict';

const { sqlIdentifier } = require('./firebird-catalog-objects.cjs');

const pageSize = 500;
const limitBytes = 2 * 1024 * 1024;
const dependencyTypes = new Map([
  [0,'Tabela'], [1,'View'], [2,'Trigger'], [3,'Coluna calculada'], [4,'Restrição CHECK'],
  [5,'Procedure'], [6,'Expressão de índice'], [7,'Exceção'], [9,'Domínio'], [10,'Índice'],
  [14,'Sequência'], [15,'Função'], [17,'Collation'],
]);
const constraintTypes = new Map([
  ['PRIMARY KEY','Chave primária'], ['UNIQUE','Restrição UNIQUE'], ['FOREIGN KEY','Chave estrangeira'],
]);

function issue(message = 'O catálogo não permitiu verificar todas as dependências. A revisão foi interrompida.') {
  throw Object.assign(new Error(message), { schemaIssue:true });
}
function name(raw) {
  if (typeof raw !== 'string' || !raw.trimEnd() || /[\u0000-\u001f\uFFFD]/.test(raw)) issue();
  return raw.trimEnd();
}
// Disambiguate dotted identifiers in labels. Never use display labels as SQL.
function pair(parent, child) {
  return [parent,child].map(name).map(part => /[."]/.test(part) ? '"' + part.replaceAll('"','""') + '"' : part).join('.');
}
function standalone(packageName, code) {
  if (packageName != null || code === 18 || code === 19) {
    issue('Há dependências em rotinas agrupadas que o editor não consegue revisar. A alteração foi bloqueada.');
  }
}

// All reads use the caller's single snapshot, including the second and later
// batches. DISTINCT plus ordering by the full projection makes offsets stable.
// The extra row belongs to the next page and is never dropped from the proof.
async function collect(query, sql, params, visit) {
  for (let start = 1; ; start += pageSize) {
    const { rows, truncated } = await query(sql + ' ROWS ' + start + ' TO ' + (start + pageSize), params, pageSize);
    if (!Array.isArray(rows) || rows.length > pageSize || (truncated && rows.length !== pageSize)) issue();
    for (const row of rows) visit(...row);
    if (!truncated) return;
  }
}

async function impact(query, domain, table, column, moved) {
  const version = await query("SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION') FROM RDB$DATABASE", [], 1);
  if (!/^[345]\./.test(version.rows[0]?.[0] ?? '')) {
    issue('A revisão completa de dependências requer Firebird 3, 4 ou 5.');
  }
  // For a reorder, fetch the source names once and reject a stale selection.
  // Restrict reads to one table, then intersect each complete result set with
  // the original names. This keeps SQL and parameter counts independent of
  // table width. The extra field in each projection participates in ordering.
  if (moved) {
    const result = await query('SELECT RDB$FIELD_NAME FROM RDB$RELATION_FIELDS WHERE RDB$RELATION_NAME = ? ORDER BY 1', [table], 65536);
    if (result.truncated) issue();
    const current = new Set(result.rows.map(([field]) => name(field)));
    for (const field of moved) {
      if (!current.has(field)) issue('Uma coluna reposicionada não existe mais. Atualize a estrutura e revise novamente.');
    }
  }
  const entries = new Map();
  let bytes = 2;
  function add(type, object) {
    if (!type) issue('O catálogo contém uma dependência de tipo não reconhecido. A alteração foi bloqueada.');
    const item = { type, object };
    const key = JSON.stringify(item);
    if (entries.has(key)) return;
    bytes += Buffer.byteLength(key) + 1;
    if (bytes > limitBytes) issue('A lista completa de dependências excede o limite de 2 MiB. A revisão foi interrompida.');
    entries.set(key, item);
  }

  // Resolve references in sets. A domain used by thousands of fields must
  // not cause thousands of catalog round trips. Every name remains bound.
  const fields = domain
    ? 'f.RDB$FIELD_SOURCE = ?'
    : moved ? 'f.RDB$RELATION_NAME = ?'
    : 'f.RDB$RELATION_NAME = ? AND f.RDB$FIELD_NAME = ?';
  const params = domain ? [domain] : moved ? [table] : [table,column];
  if (domain) {
    await collect(query, `
      SELECT DISTINCT CASE WHEN r.RDB$VIEW_BLR IS NULL THEN 0 ELSE 1 END,
        f.RDB$RELATION_NAME, f.RDB$FIELD_NAME
      FROM RDB$RELATION_FIELDS f JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = f.RDB$RELATION_NAME
      WHERE ${fields} ORDER BY 1,2,3`, params,
      (isView, relation, field) => add(isView ? 'Coluna da view' : 'Coluna da tabela', pair(relation, field)));
  }

  // RDB$DEPENDENCIES does not describe every simple index or foreign key.
  // Include local constraints and incoming FKs even when their names differ
  // from those of the backing indices. Composite constraints appear once.
  await collect(query, `
    SELECT DISTINCT i.RDB$INDEX_NAME, i.RDB$RELATION_NAME, c.RDB$CONSTRAINT_NAME, c.RDB$CONSTRAINT_TYPE,
      fk.RDB$RELATION_NAME, fk.RDB$CONSTRAINT_NAME, f.RDB$FIELD_NAME
    FROM RDB$RELATION_FIELDS f
    JOIN RDB$INDICES i ON i.RDB$RELATION_NAME = f.RDB$RELATION_NAME
    JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = i.RDB$INDEX_NAME AND s.RDB$FIELD_NAME = f.RDB$FIELD_NAME
    LEFT JOIN RDB$RELATION_CONSTRAINTS c ON c.RDB$INDEX_NAME = i.RDB$INDEX_NAME
    LEFT JOIN RDB$REF_CONSTRAINTS rc ON rc.RDB$CONST_NAME_UQ = c.RDB$CONSTRAINT_NAME
    LEFT JOIN RDB$RELATION_CONSTRAINTS fk ON fk.RDB$CONSTRAINT_NAME = rc.RDB$CONSTRAINT_NAME
    WHERE ${fields} ORDER BY 1,2,3,4,5,6,7`, params,
    (index, relation, constraint, kind, child, foreign, field) => {
      if (moved && !moved.has(name(field))) return;
      add('Índice', name(index));
      if (constraint != null) add(constraintTypes.get(name(kind)), pair(relation,constraint));
      if (foreign != null) add('Chave estrangeira', pair(child,foreign));
    });

  const direct = domain ? ' OR (d.RDB$DEPENDED_ON_TYPE = 9 AND d.RDB$DEPENDED_ON_NAME = ?)' : '';
  const args = domain ? [domain,domain] : params;
  await collect(query, `
    SELECT DISTINCT d.RDB$DEPENDENT_TYPE, d.RDB$DEPENDENT_NAME, d.RDB$PACKAGE_NAME,
      v.RDB$RELATION_NAME, v.RDB$FIELD_NAME, c.RDB$RELATION_NAME, c.RDB$CONSTRAINT_NAME, d.RDB$FIELD_NAME
    FROM RDB$DEPENDENCIES d
    LEFT JOIN RDB$RELATION_FIELDS v ON d.RDB$DEPENDENT_TYPE = 3 AND v.RDB$FIELD_SOURCE = d.RDB$DEPENDENT_NAME
    LEFT JOIN RDB$CHECK_CONSTRAINTS k ON d.RDB$DEPENDENT_TYPE = 2 AND k.RDB$TRIGGER_NAME = d.RDB$DEPENDENT_NAME
    LEFT JOIN RDB$RELATION_CONSTRAINTS c ON c.RDB$CONSTRAINT_NAME = k.RDB$CONSTRAINT_NAME AND c.RDB$CONSTRAINT_TYPE = 'CHECK'
    WHERE (d.RDB$DEPENDED_ON_TYPE IN (0,1) AND EXISTS (
      SELECT 1 FROM RDB$RELATION_FIELDS f WHERE ${fields}
      AND f.RDB$RELATION_NAME = d.RDB$DEPENDED_ON_NAME AND f.RDB$FIELD_NAME = d.RDB$FIELD_NAME
    ))${direct} ORDER BY 1,2,3,4,5,6,7,8`, args,
    (code, raw, packageName, computedTable, computedField, checkTable, checkName, field) => {
      if (moved && !moved.has(name(field))) return;
      standalone(packageName, code);
      if (checkName != null) add('Restrição CHECK', pair(checkTable, checkName));
      else if (code === 3) add('Coluna calculada', pair(computedTable, computedField));
      else add(dependencyTypes.get(code), name(raw));
    });

  // Also resolve declarations using a domain or TYPE OF COLUMN directly,
  // including function return values. Names below are constants, not input.
  for (const [source, routine, type] of [
    ['RDB$PROCEDURE_PARAMETERS','RDB$PROCEDURE_NAME','Procedure'],
    ['RDB$FUNCTION_ARGUMENTS','RDB$FUNCTION_NAME','Função'],
  ]) {
    await collect(query, `
      SELECT DISTINCT p.${routine}, p.RDB$PACKAGE_NAME, p.RDB$FIELD_NAME
      FROM ${source} p
      WHERE EXISTS (SELECT 1 FROM RDB$RELATION_FIELDS f WHERE ${fields}
        AND f.RDB$RELATION_NAME = p.RDB$RELATION_NAME AND f.RDB$FIELD_NAME = p.RDB$FIELD_NAME)
      ${domain ? 'OR p.RDB$FIELD_SOURCE = ?' : ''} ORDER BY 1,2,3`, args,
      (raw, packageName, field) => {
        if (moved && !moved.has(name(field))) return;
        standalone(packageName);
        add(type, name(raw));
      });
  }
  return Array.from(entries.values());
}

async function domainImpact(query, domain) {
  return impact(query, name(domain));
}
async function columnImpact(query, table, column) {
  return impact(query, null, name(table), name(column));
}
async function columnsImpact(query, table, columns) {
  if (!Array.isArray(columns)) issue();
  if (!columns.length) return [];
  return impact(query, null, name(table), null, new Set(columns.map(name)));
}

// Validate the whole domain, never a displayed or filtered page. Resolve the
// identifiers afresh from the transaction and quote table and column separately.
// The bound exceeds the number of references that fit in a 2 MiB review.
async function assertDomainNotNull(query, domain, major) {
  if (![3,4,5].includes(major)) issue('A verificação de NULL requer Firebird 3, 4 ou 5.');
  const { rows, truncated } = await query(`
    SELECT f.RDB$RELATION_NAME, f.RDB$FIELD_NAME, r.RDB$RELATION_TYPE
    FROM RDB$RELATION_FIELDS f LEFT JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = f.RDB$RELATION_NAME
    WHERE f.RDB$FIELD_SOURCE = ? ORDER BY 1,2`, [name(domain)], 65536);
  if (truncated) issue('O catálogo não retornou todos os campos do domínio. Não foi possível verificar os NULLs.');
  const tables = new Map();
  for (const [rawTable, rawField, kind] of rows) {
    if (kind !== 0) issue('Há referências fora de tabelas persistentes. Não foi possível verificar todos os NULLs.');
    const table = name(rawTable), field = name(rawField);
    if (!tables.has(table)) tables.set(table, []);
    tables.get(table).push(field);
  }
  for (const [table, fields] of tables) {
    const hasNull = async batch => {
      const predicate = batch.map(field => sqlIdentifier(field) + ' IS NULL').join(' OR ');
      const result = await query('SELECT FIRST 1 1 FROM ' + sqlIdentifier(table) + ' WHERE ' + predicate, [], 1);
      return result.rows.length > 0;
    };
    // A successful check scans each table once per 100 fields. Only a failing
    // batch needs additional probes to identify one offending column by name.
    for (let i = 0; i < fields.length; i += 100) {
      let batch = fields.slice(i, i + 100);
      if (!await hasNull(batch)) continue;
      while (batch.length > 1) {
        const middle = Math.ceil(batch.length / 2);
        const left = batch.slice(0, middle);
        batch = await hasNull(left) ? left : batch.slice(middle);
      }
      issue('Há registros com NULL em ' + pair(table,batch[0]) + '. Corrija os dados antes de tornar o domínio obrigatório.');
    }
  }
}

module.exports = { domainImpact, columnImpact, columnsImpact, assertDomainNotNull };
