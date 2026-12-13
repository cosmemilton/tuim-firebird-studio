'use strict';

// A snapshot is supplied by firebird-catalog.cjs. Only fixed SELECT templates are
// prepared here. Reconstructed statements and source text are strictly output.
const { sqlIdentifier: ident, fieldProperties, fieldType, storedSource, sourceLimit } = require('./firebird-catalog-objects.cjs');

const text = value => value == null ? '' : String(value).trimEnd();
const literal = value => "'" + String(value).replaceAll("'", "''") + "'";
const list = values => '(' + values.map(ident).join(', ') + ')';
const fragment = field => `CAST(SUBSTRING(${field} FROM 1 FOR 4001) AS VARCHAR(4001) CHARACTER SET UTF8)`;
const objectTypes = {
  table: ['RELATION', 0], view: ['RELATION', 1], trigger: ['TRIGGER', 2], procedure: ['PROCEDURE', 5],
  function: ['FUNCTION', 15], domain: ['FIELD', 9], sequence: ['GENERATOR', 14], exception: ['EXCEPTION', 7],
  role: ['ROLE', 13], index: ['INDEX', 6],
};
const dependencyKinds = { 0: 'table', 1: 'view', 2: 'trigger', 5: 'procedure', 7: 'exception', 9: 'domain', 10: 'index', 14: 'sequence', 15: 'function' };
const ddlActions = ['CREATE', 'ALTER', 'DROP'];
const ddlEvents = [
  null, ...['TABLE', 'PROCEDURE', 'FUNCTION', 'TRIGGER'].flatMap(kind => ddlActions.map(action => action + ' ' + kind)),
  null, null, null, // Reserved bits and the DDL discriminator.
  ...['EXCEPTION', 'VIEW', 'DOMAIN', 'ROLE', 'INDEX', 'SEQUENCE', 'USER'].flatMap(kind => ddlActions.map(action => action + ' ' + kind)),
  'CREATE COLLATION', 'DROP COLLATION', 'ALTER CHARACTER SET', 'CREATE PACKAGE', 'ALTER PACKAGE', 'DROP PACKAGE',
  'CREATE PACKAGE BODY', 'DROP PACKAGE BODY', 'CREATE MAPPING', 'ALTER MAPPING', 'DROP MAPPING',
];

function triggerEvent(type) {
  const mask = BigInt(type);
  if ((mask & 0x4000n) !== 0n) {
    const phase = (mask & 1n) ? 'AFTER ' : 'BEFORE ';
    if ((mask & ~1n) === 0x7fffffffffffdffen) return phase + 'ANY DDL STATEMENT';
    let remaining = mask & ~0x4001n;
    const events = [];
    ddlEvents.forEach((event, index) => {
      const bit = 1n << BigInt(index);
      if (event && (remaining & bit)) {
        events.push(event);
        remaining &= ~bit;
      }
    });
    return !remaining && events.length ? phase + events.join(' OR ') : null;
  }
  if (mask >= 8192n) {
    const event = ['CONNECT', 'DISCONNECT', 'TRANSACTION START', 'TRANSACTION COMMIT', 'TRANSACTION ROLLBACK'][Number(mask - 8192n)];
    return event && 'ON ' + event;
  }
  // DML: three ordered pairs of event bits, preceded by the phase bit.
  const code = Number(mask) + 1;
  const events = [1, 3, 5].map(shift => ['', 'INSERT', 'UPDATE', 'DELETE'][(code >> shift) & 3]).filter(Boolean);
  return code > 0 && code < 128 && events.length ? (code & 1 ? 'AFTER ' : 'BEFORE ') + events.join(' OR ') : null;
}

class Unsupported extends Error {}
function expression(value, label) {
  if (value && Array.from(value).length > 4000) throw new Unsupported(`${label} excede 4.000 caracteres. Definição omitida para evitar SQL truncado.`);
  return value?.trim() || '';
}

function psql(statement) {
  let term = '^';
  while (term.length <= 16 && statement.includes(term)) term += '^';
  if (term.length > 16) throw new Unsupported('Não foi possível escolher um terminador seguro para o corpo PSQL.');
  return `SET TERM ${term} ;\n${statement.trimEnd().replace(/;$/, '')}\n${term}\nSET TERM ; ${term}`;
}

function depend(result, kind, rawName) {
  const name = text(rawName);
  if (!name || (kind === result.kind && name === result.name) || /^(RDB|MON|SEC)\$/.test(name)) return;
  if (!result.dependencies.some(d => d.kind === kind && d.name === name)) result.dependencies.push({ kind, name });
}

async function dependencies(query, result) {
  const { kind, name } = result;
  const predicates = ['(d.RDB$DEPENDENT_NAME = ? AND d.RDB$DEPENDENT_TYPE = ?)'];
  const params = [name, objectTypes[kind][1]];
  if (kind === 'table') {
    // Computed expressions and CHECK conditions belong to implicit fields/triggers.
    predicates.push(`(d.RDB$DEPENDENT_TYPE = 3 AND d.RDB$DEPENDENT_NAME IN (
      SELECT RDB$FIELD_SOURCE FROM RDB$RELATION_FIELDS WHERE RDB$RELATION_NAME = ?))`,
      `(d.RDB$DEPENDENT_TYPE = 2 AND d.RDB$DEPENDENT_NAME IN (
        SELECT x.RDB$TRIGGER_NAME FROM RDB$RELATION_CONSTRAINTS c
        JOIN RDB$CHECK_CONSTRAINTS x ON x.RDB$CONSTRAINT_NAME = c.RDB$CONSTRAINT_NAME
        WHERE c.RDB$RELATION_NAME = ? AND c.RDB$CONSTRAINT_TYPE = 'CHECK'))`);
    params.push(name, name);
  }
  const rows = await query(`SELECT DISTINCT d.RDB$DEPENDED_ON_TYPE, d.RDB$DEPENDED_ON_NAME
    FROM RDB$DEPENDENCIES d WHERE d.RDB$PACKAGE_NAME IS NULL AND (${predicates.join(' OR ')}) ORDER BY 1,2`, params);
  for (const [type, target] of rows) {
    const targetKind = dependencyKinds[type];
    if (targetKind) depend(result, targetKind, target);
    else if (![3, 4, 6].includes(type)) result.warnings.push(`Dependência não exportada automaticamente: ${text(target)} (tipo ${type}).`);
  }
}

async function related(query, result) {
  const rows = await query(`SELECT 'trigger', RDB$TRIGGER_NAME FROM RDB$TRIGGERS
    WHERE RDB$RELATION_NAME = ? AND COALESCE(RDB$SYSTEM_FLAG, 0) = 0
    UNION ALL
    SELECT 'index', i.RDB$INDEX_NAME FROM RDB$INDICES i
    WHERE i.RDB$RELATION_NAME = ? AND COALESCE(i.RDB$SYSTEM_FLAG, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS c WHERE c.RDB$INDEX_NAME = i.RDB$INDEX_NAME)
    ORDER BY 1, 2`, [result.name, result.name]);
  result.related = rows.map(([kind, name]) => ({ kind: text(kind), name: text(name) }));
}

function comment(result, target, description) {
  if (!description) return '';
  if (Array.from(description).length > 4000) {
    result.warnings.push(`Comentário de ${target} omitido por exceder 4.000 caracteres.`);
    return '';
  }
  return `\nCOMMENT ON ${target} IS ${literal(description)};`;
}

const fieldColumns = `${fieldProperties}, f.RDB$FIELD_NAME, cs.RDB$CHARACTER_SET_NAME,
  f.RDB$DIMENSIONS, f.RDB$SEGMENT_LENGTH, co.RDB$COLLATION_NAME`;
function fieldJoins(collationId) {
  return `LEFT JOIN RDB$CHARACTER_SETS cs ON cs.RDB$CHARACTER_SET_ID = f.RDB$CHARACTER_SET_ID
    LEFT JOIN RDB$COLLATIONS co ON co.RDB$CHARACTER_SET_ID = f.RDB$CHARACTER_SET_ID
      AND co.RDB$COLLATION_ID = NULLIF(${collationId}, 0)`;
}

async function fieldDefinition(query, result, properties, useDomain = true) {
  const [code, sub, precision, scale, length, field, charset, dimensions, segment, collation] = properties;
  const domain = text(field);
  const collate = collation ? ' COLLATE ' + ident(text(collation)) : '';
  if (useDomain && domain && !domain.startsWith('RDB$')) {
    depend(result, 'domain', domain);
    return { type: ident(domain), collate };
  }
  let type = fieldType(code, sub, precision, scale, length);
  if (!code || [9, 40].includes(code) || type.startsWith('Tipo ') || type.includes('null')) {
    throw new Unsupported(`Tipo de campo ${code} não representável em DDL. Definição omitida.`);
  }
  if (code === 261 && segment) type += ' SEGMENT SIZE ' + segment;
  if (dimensions) {
    const ranges = await query(`SELECT RDB$LOWER_BOUND, RDB$UPPER_BOUND FROM RDB$FIELD_DIMENSIONS
      WHERE RDB$FIELD_NAME = ? ORDER BY RDB$DIMENSION`, [domain]);
    if (ranges.length !== dimensions) throw new Unsupported('Dimensões do array incompletas no catálogo.');
    type += '[' + ranges.map(([lo, hi]) => lo + ':' + hi).join(', ') + ']';
  }
  if (charset && [14, 37, 261].includes(code)) type += ' CHARACTER SET ' + ident(text(charset));
  return { type, collate };
}

async function domainDdl(query, result) {
  const [[required, def, check, ...properties]] = await query(`SELECT f.RDB$NULL_FLAG,
    ${fragment('f.RDB$DEFAULT_SOURCE')}, ${fragment('f.RDB$VALIDATION_SOURCE')}, ${fieldColumns}
    FROM RDB$FIELDS f ${fieldJoins('f.RDB$COLLATION_ID')} WHERE f.RDB$FIELD_NAME = ?`, [result.name]);
  const { type, collate } = await fieldDefinition(query, result, properties, false);
  return ['CREATE DOMAIN', ident(result.name), 'AS', type, expression(def, 'DEFAULT'),
    required && 'NOT NULL', expression(check, 'CHECK')].filter(Boolean).join(' ') + collate + ';';
}

function referenceAction(event, rawRule) {
  const rule = text(rawRule);
  if (!rule || ['NO ACTION', 'RESTRICT'].includes(rule)) return '';
  if (!['CASCADE', 'SET NULL', 'SET DEFAULT'].includes(rule)) throw new Unsupported(`Regra de chave estrangeira não suportada: ${rule}.`);
  return ` ON ${event} ${rule}`;
}

async function constraints(query, result) {
  const data = await query(`SELECT c.RDB$CONSTRAINT_NAME, c.RDB$CONSTRAINT_TYPE, c.RDB$INDEX_NAME, i.RDB$INDEX_TYPE,
      s.RDB$FIELD_NAME, t.RDB$RELATION_NAME, f.RDB$FIELD_NAME, rc.RDB$UPDATE_RULE, rc.RDB$DELETE_RULE
    FROM RDB$RELATION_CONSTRAINTS c
    JOIN RDB$INDICES i ON i.RDB$INDEX_NAME = c.RDB$INDEX_NAME
    JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME = c.RDB$INDEX_NAME
    LEFT JOIN RDB$REF_CONSTRAINTS rc ON rc.RDB$CONSTRAINT_NAME = c.RDB$CONSTRAINT_NAME
    LEFT JOIN RDB$RELATION_CONSTRAINTS t ON t.RDB$CONSTRAINT_NAME = rc.RDB$CONST_NAME_UQ
    LEFT JOIN RDB$INDEX_SEGMENTS f ON f.RDB$INDEX_NAME = t.RDB$INDEX_NAME AND f.RDB$FIELD_POSITION = s.RDB$FIELD_POSITION
    WHERE c.RDB$RELATION_NAME = ? ORDER BY c.RDB$CONSTRAINT_NAME, s.RDB$FIELD_POSITION`, [result.name]);
  const groups = new Map();
  for (const [key, type, idx, desc, col, parent, pk, update, del] of data) {
    if (!groups.has(key)) groups.set(key, { type: text(type), idx: text(idx), desc, parent: text(parent), update, del, cols: [], targets: [] });
    const group = groups.get(key);
    group.cols.push(text(col));
    if (pk) group.targets.push(text(pk));
  }
  const inline = [], foreign = [];
  for (const [raw, g] of groups) {
    const key = text(raw);
    if (!['UNIQUE', 'PRIMARY KEY', 'FOREIGN KEY'].includes(g.type)) throw new Unsupported(`Restrição não representada: ${key}.`);
    const named = /^INTEG_\d+$/.test(key) ? '' : 'CONSTRAINT ' + ident(key) + ' ';
    const index = !g.idx.startsWith('RDB$') && (g.desc || g.idx !== key)
      ? ' USING ' + (g.desc ? 'DESCENDING ' : '') + 'INDEX ' + ident(g.idx) : '';
    const declaration = named + g.type + ' ' + list(g.cols);
    if (g.type !== 'FOREIGN KEY') {
      inline.push(declaration + index);
      continue;
    }
    if (!g.parent || g.targets.length !== g.cols.length) throw new Unsupported(`Referência incompleta da chave ${key}.`);
    depend(result, 'table', g.parent);
    foreign.push(`ALTER TABLE ${ident(result.name)} ADD ${declaration} REFERENCES ${ident(g.parent)} ${list(g.targets)}` +
      referenceAction('UPDATE', g.update) + referenceAction('DELETE', g.del) + index + ';');
  }
  if (foreign.length) result.postDdl = foreign.join('\n');
  const checks = await query(`SELECT c.RDB$CONSTRAINT_NAME, ${fragment('t.RDB$TRIGGER_SOURCE')}
    FROM RDB$RELATION_CONSTRAINTS c LEFT JOIN RDB$CHECK_CONSTRAINTS x ON x.RDB$CONSTRAINT_NAME = c.RDB$CONSTRAINT_NAME
    LEFT JOIN RDB$TRIGGERS t ON t.RDB$TRIGGER_NAME = x.RDB$TRIGGER_NAME
    WHERE c.RDB$RELATION_NAME = ? AND c.RDB$CONSTRAINT_TYPE = 'CHECK' ORDER BY c.RDB$CONSTRAINT_NAME`, [result.name]);
  for (const [key, value] of new Map(checks)) {
    const check = expression(value, 'CHECK');
    if (!check) throw new Unsupported(`Fonte da restrição ${text(key)} indisponível.`);
    inline.push((/^INTEG_\d+$/.test(text(key)) ? '' : 'CONSTRAINT ' + ident(text(key)) + ' ') + check);
  }
  const namedNotNull = await query(`SELECT c.RDB$CONSTRAINT_NAME, x.RDB$TRIGGER_NAME
    FROM RDB$RELATION_CONSTRAINTS c JOIN RDB$CHECK_CONSTRAINTS x ON x.RDB$CONSTRAINT_NAME = c.RDB$CONSTRAINT_NAME
    WHERE c.RDB$RELATION_NAME = ? AND c.RDB$CONSTRAINT_TYPE = 'NOT NULL'`, [result.name]);
  const notNull = new Map(namedNotNull.filter(([key]) => !/^INTEG_\d+$/.test(text(key))).map(([key, field]) => [text(field), ident(text(key))]));
  return { inline, notNull };
}

async function tableDdl(query, result, capabilities) {
  const [[kind]] = await query('SELECT RDB$RELATION_TYPE FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = ?', [result.name]);
  if (![0, 4, 5].includes(kind)) throw new Unsupported('Tabela externa ou de tipo especial. A definição e o caminho de arquivo foram omitidos.');
  const rows = await query(`SELECT r.RDB$FIELD_NAME, r.RDB$NULL_FLAG, ${fragment('r.RDB$DEFAULT_SOURCE')},
    ${fragment('f.RDB$COMPUTED_SOURCE')}, r.RDB$IDENTITY_TYPE, CAST(g.RDB$INITIAL_VALUE AS VARCHAR(40)), g.RDB$GENERATOR_INCREMENT,
    ${fragment('r.RDB$DESCRIPTION')}, ${fieldColumns}
    FROM RDB$RELATION_FIELDS r JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = r.RDB$FIELD_SOURCE
    LEFT JOIN RDB$GENERATORS g ON g.RDB$GENERATOR_NAME = r.RDB$GENERATOR_NAME
    ${fieldJoins("COALESCE(r.RDB$COLLATION_ID, CASE WHEN f.RDB$FIELD_NAME STARTING WITH 'RDB$' THEN f.RDB$COLLATION_ID END)")}
    WHERE r.RDB$RELATION_NAME = ? ORDER BY r.RDB$FIELD_POSITION`, [result.name]);
  const { inline, notNull } = await constraints(query, result);
  const table = ident(result.name);
  const columns = [];
  let comments = '';
  for (const [raw, required, def, computed, identity, start, step, description, ...properties] of rows) {
    const name = ident(text(raw));
    const { type, collate } = await fieldDefinition(query, result, properties);
    let declaration = name + ' ' + type;
    if (computed) {
      // An inferred scaled integer may be reported as BIGINT with subtype 0.
      // Spelling out BIGINT would discard its scale. Let the engine infer it.
      const [code, subtype, , scale] = properties;
      if ([7, 8, 16, 26].includes(code) && !subtype && scale < 0) declaration = name;
      declaration += ' COMPUTED BY ' + expression(computed, 'Coluna calculada ' + name);
    } else {
      if (identity != null) {
        declaration += ' GENERATED ' + (identity === 0 ? 'ALWAYS' : 'BY DEFAULT') + ' AS IDENTITY';
        const options = [];
        if (start != null) options.push('START WITH ' + text(start).trim());
        if (step && step !== 1) {
          if (capabilities.identityStep) options.push('INCREMENT BY ' + step);
          else result.warnings.push(`Incremento de identidade não representado em ${name}.`);
        }
        if (options.length) declaration += ' (' + options.join(' ') + ')';
      }
      if (def) declaration += ' ' + expression(def, 'DEFAULT de ' + name);
      if (required) declaration += (notNull.has(text(raw)) ? ' CONSTRAINT ' + notNull.get(text(raw)) : '') + ' NOT NULL';
    }
    columns.push(declaration + collate);
    comments += comment(result, 'COLUMN ' + table + '.' + name, description);
  }
  if (!columns.length) throw new Unsupported('Colunas da tabela indisponíveis no catálogo.');
  const suffix = kind === 4 ? ' ON COMMIT PRESERVE ROWS' : kind === 5 ? ' ON COMMIT DELETE ROWS' : '';
  return 'CREATE ' + (kind ? 'GLOBAL TEMPORARY ' : '') + 'TABLE ' + table + ' (\n  ' +
    columns.concat(inline).join(',\n  ') + '\n)' + suffix + ';' + comments;
}

async function viewDdl(query, result, source) {
  const sql = await source('RDB$VIEW_SOURCE');
  const rows = await query(`SELECT RDB$FIELD_NAME, ${fragment('RDB$DESCRIPTION')} FROM RDB$RELATION_FIELDS
    WHERE RDB$RELATION_NAME = ? ORDER BY RDB$FIELD_POSITION`, [result.name]);
  if (!rows.length) throw new Unsupported('Colunas da view indisponíveis.');
  const view = ident(result.name);
  const columns = rows.map(([field]) => text(field));
  return `CREATE VIEW ${view} ${list(columns)} AS\n${sql.replace(/;$/, '')}\n;` +
    rows.map(([field, desc]) => comment(result, 'COLUMN ' + view + '.' + ident(text(field)), desc)).join('');
}

async function indexDdl(query, result, source, capabilities) {
  const [[owner, unique, inactive, desc, constraint, computed, partial]] = await query(`SELECT i.RDB$RELATION_NAME,
    i.RDB$UNIQUE_FLAG, i.RDB$INDEX_INACTIVE, i.RDB$INDEX_TYPE, c.RDB$CONSTRAINT_NAME,
    CASE WHEN i.RDB$EXPRESSION_BLR IS NULL THEN 0 ELSE 1 END,
    ${capabilities.partial ? 'CASE WHEN i.RDB$CONDITION_BLR IS NULL THEN 0 ELSE 1 END' : '0'}
    FROM RDB$INDICES i LEFT JOIN RDB$RELATION_CONSTRAINTS c ON c.RDB$INDEX_NAME = i.RDB$INDEX_NAME WHERE i.RDB$INDEX_NAME = ?`, [result.name]);
  depend(result, 'table', owner);
  if (constraint) throw new Unsupported(`Índice criado pela restrição ${text(constraint)} de ${text(owner)}. Extraia a tabela para incluí-lo.`);
  const index = ident(result.name);
  let sql = 'CREATE ' + (unique ? 'UNIQUE ' : '') + (desc ? 'DESCENDING ' : '') + 'INDEX ' + index + ' ON ' + ident(text(owner));
  if (computed) sql += ' COMPUTED BY ' + await source('RDB$EXPRESSION_SOURCE');
  else {
    const fields = await query('SELECT RDB$FIELD_NAME FROM RDB$INDEX_SEGMENTS WHERE RDB$INDEX_NAME = ? ORDER BY RDB$FIELD_POSITION', [result.name]);
    if (!fields.length) throw new Unsupported('Colunas do índice indisponíveis.');
    sql += ' ' + list(fields.map(([name]) => text(name)));
  }
  if (partial) {
    const condition = await source('RDB$CONDITION_SOURCE');
    sql += '\n' + (/^WHERE\b/i.test(condition) ? condition : 'WHERE ' + condition);
  }
  return sql + ';' + (inactive ? `\nALTER INDEX ${index} INACTIVE;` : '');
}

async function routineDdl(query, result, source) {
  const proc = result.kind === 'procedure';
  const base = proc ? 'PROCEDURE' : 'FUNCTION';
  const params = proc ? 'RDB$PROCEDURE_PARAMETERS' : 'RDB$FUNCTION_ARGUMENTS';
  const arg = proc ? 'p.RDB$PARAMETER_NAME' : 'p.RDB$ARGUMENT_NAME';
  const mechanism = proc ? 'p.RDB$PARAMETER_MECHANISM' : 'p.RDB$ARGUMENT_MECHANISM';
  const position = proc ? 'p.RDB$PARAMETER_TYPE, p.RDB$PARAMETER_NUMBER' : 'p.RDB$ARGUMENT_POSITION';
  const direction = proc ? 'p.RDB$PARAMETER_TYPE' : 'CASE WHEN p.RDB$ARGUMENT_POSITION = a.RDB$RETURN_ARGUMENT THEN 1 ELSE 0 END';
  const body = await source(`RDB$${base}_SOURCE`);
  const rows = await query(`SELECT ${arg}, ${direction}, ${mechanism}, p.RDB$RELATION_NAME, p.RDB$FIELD_NAME,
    p.RDB$NULL_FLAG, ${fragment('p.RDB$DEFAULT_SOURCE')}, ${fragment('p.RDB$DESCRIPTION')}, ${fieldColumns}
    FROM ${params} p JOIN RDB$${base}S a ON a.RDB$${base}_NAME = p.RDB$${base}_NAME AND a.RDB$PACKAGE_NAME IS NULL
    LEFT JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME = p.RDB$FIELD_SOURCE
    ${fieldJoins('p.RDB$COLLATION_ID')}
    WHERE p.RDB$${base}_NAME = ? AND p.RDB$PACKAGE_NAME IS NULL ORDER BY ${position}`, [result.name]);
  const input = [], output = [];
  let comments = '';
  for (const [raw, out, typeOf, table, field, required, def, description, ...properties] of rows) {
    if (!raw && (proc || !out)) throw new Unsupported('Parâmetro sem nome no catálogo.');
    let type;
    if (table && field) {
      type = 'TYPE OF COLUMN ' + ident(text(table)) + '.' + ident(text(field));
      const [[isView]] = await query('SELECT CASE WHEN RDB$VIEW_BLR IS NULL THEN 0 ELSE 1 END FROM RDB$RELATIONS WHERE RDB$RELATION_NAME = ?', [text(table)]);
      depend(result, isView ? 'view' : 'table', table);
    } else {
      const definition = await fieldDefinition(query, result, properties);
      type = (typeOf === 1 ? 'TYPE OF ' : '') + definition.type;
    }
    const name = (proc || !out) ? ident(text(raw)) + ' ' : '';
    const collate = properties[9] ? ' COLLATE ' + ident(text(properties[9])) : '';
    const declaration = name + type + (required ? ' NOT NULL' : '') + collate +
      (def ? ' ' + expression(def, 'Valor padrão do parâmetro ' + name) : '');
    (out ? output : input).push(declaration);
    if (description && raw) comments += comment(result, 'PARAMETER ' + ident(result.name) + '.' + ident(text(raw)), description);
  }
  if (!proc && output.length !== 1) throw new Unsupported('Tipo de retorno da função indisponível.');
  let ddl = 'CREATE ' + base + ' ' + ident(result.name);
  if (input.length) ddl += ' (\n  ' + input.join(',\n  ') + '\n)';
  if (output.length) ddl += '\nRETURNS ' + (proc ? '(\n  ' + output.join(',\n  ') + '\n)' : output[0]);
  if (!proc) {
    const [[deterministic]] = await query('SELECT RDB$DETERMINISTIC_FLAG FROM RDB$FUNCTIONS WHERE RDB$FUNCTION_NAME = ? AND RDB$PACKAGE_NAME IS NULL', [result.name]);
    if (deterministic) ddl += '\nDETERMINISTIC';
  }
  return psql(ddl + '\nAS\n' + body) + comments;
}

async function triggerDdl(query, result, source) {
  const [[relation, isView, type, position, inactive]] = await query(`SELECT t.RDB$RELATION_NAME,
    CASE WHEN r.RDB$VIEW_BLR IS NULL THEN 0 ELSE 1 END, TRIM(CAST(t.RDB$TRIGGER_TYPE AS VARCHAR(30))),
    t.RDB$TRIGGER_SEQUENCE, t.RDB$TRIGGER_INACTIVE FROM RDB$TRIGGERS t
    LEFT JOIN RDB$RELATIONS r ON r.RDB$RELATION_NAME = t.RDB$RELATION_NAME WHERE t.RDB$TRIGGER_NAME = ?`, [result.name]);
  const event = triggerEvent(type);
  if (!event) throw new Unsupported(`Tipo de trigger ${type} não reconhecido. A definição foi omitida.`);
  if (relation) depend(result, isView ? 'view' : 'table', relation);
  const body = await source('RDB$TRIGGER_SOURCE');
  const target = relation ? ' FOR ' + ident(text(relation)) : '';
  return psql(`CREATE TRIGGER ${ident(result.name)}${target}\n${inactive ? 'INACTIVE' : 'ACTIVE'} ${event} POSITION ${position ?? 0}\n` +
    (/^AS\b/i.test(body) ? body : 'AS\n' + body));
}

async function declaration(query, result, source, capabilities) {
  const { kind, name } = result;
  switch (kind) {
    case 'domain': return domainDdl(query, result);
    case 'table': return tableDdl(query, result, capabilities);
    case 'view': return viewDdl(query, result, source);
    case 'index': return indexDdl(query, result, source, capabilities);
    case 'procedure':
    case 'function': return routineDdl(query, result, source);
    case 'trigger': return triggerDdl(query, result, source);
    case 'sequence': {
      const [[initial, increment]] = await query('SELECT CAST(RDB$INITIAL_VALUE AS VARCHAR(40)), RDB$GENERATOR_INCREMENT FROM RDB$GENERATORS WHERE RDB$GENERATOR_NAME = ?', [name]);
      return 'CREATE SEQUENCE ' + ident(name) + (initial != null ? ' START WITH ' + initial.trim() : '') +
        (increment != null ? ' INCREMENT BY ' + increment : '') + ';';
    }
    case 'exception': {
      const [[message]] = await query('SELECT RDB$MESSAGE FROM RDB$EXCEPTIONS WHERE RDB$EXCEPTION_NAME = ?', [name]);
      return 'CREATE EXCEPTION ' + ident(name) + ' ' + literal(message) + ';';
    }
    case 'role':
      result.warnings.push('A role é criada sem membros, privilégios de sistema ou concessões.');
      return 'CREATE ROLE ' + ident(name) + ';';
    default: throw new Unsupported('Tipo de objeto não suportado.');
  }
}

async function readMetadata(raw, objects, verifyObject) {
  // Preserve the same transaction and attachment for the entire batch. Never
  // return a partial list of columns, constraints or dependencies as complete.
  async function query(sql, params) {
    const { rows, truncated } = await raw(sql, params, 4096);
    if (truncated) throw new Unsupported('O catálogo excede 4.096 registros para esta definição. DDL omitido.');
    return rows;
  }
  const [[ods, minor, dialect]] = await query('SELECT MON$ODS_MAJOR, MON$ODS_MINOR, MON$SQL_DIALECT FROM MON$DATABASE');
  const capabilities = { identityStep: ods >= 13, partial: ods > 13 || (ods === 13 && minor >= 1) };
  const results = [];
  for (const object of objects) {
    await verifyObject(raw, object);
    const { kind, name } = object;
    const result = { kind, name, ddl: '', dependencies: [], warnings: [] };
    const [base] = objectTypes[kind];
    const table = kind === 'index' ? 'RDB$INDICES' : `RDB$${base}S`;
    const selection = `FROM ${table} WHERE RDB$${base}_NAME = ?` + (['procedure','function'].includes(kind) ? ' AND RDB$PACKAGE_NAME IS NULL' : '');
    const source = async field => {
      const value = await storedSource(raw, field, selection, name);
      if (!value.trim()) throw new Unsupported('Fonte indisponível no catálogo ou rotina externa. DDL omitido.');
      if (value.length > sourceLimit) throw new Unsupported('Fonte maior que 65.536 caracteres. DDL omitido para evitar truncamento.');
      return value.trim();
    };
    try {
      if (dialect !== 3) result.warnings.push('O script usa dialeto 3. Revise identificadores e tipos do dialeto de origem.');
      await dependencies(query, result);
      if (kind === 'table' || kind === 'view') await related(query, result);
      const ddl = await declaration(query, result, source, capabilities);
      const [[description]] = await query(`SELECT ${fragment('RDB$DESCRIPTION')} ${selection}`, [name]);
      result.ddl = ddl + comment(result, kind.toUpperCase() + ' ' + ident(name), description);
      if (ods >= 13 && ['table','view','procedure','function','trigger'].includes(kind)) {
        const [[security]] = await query('SELECT RDB$SQL_SECURITY ' + selection, [name]);
        if (security != null) result.warnings.push('A cláusula SQL SECURITY não foi incluída. Confira o contexto de execução.');
      }
    } catch (error) {
      if (!(error instanceof Unsupported)) throw error;
      result.ddl = '';
      delete result.postDdl;
      result.warnings.push(error.message);
    }
    results.push(result);
  }
  return results;
}

module.exports = { readMetadata };
