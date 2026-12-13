'use strict';

const sqlIdentifier = name => '"' + name.replaceAll('"', '""') + '"';
const text = value => value == null ? null : String(value).trimEnd();
const yesNo = flag => flag ? 'Sim' : 'Não';
const infoLimit = 4000;
const sourceLimit = 64 * 1024;
const asText = expr => 'CAST(SUBSTRING(' + expr + ' FROM 1 FOR ' + (infoLimit + 1) + ') AS VARCHAR(' + (infoLimit + 1) + ') CHARACTER SET UTF8)';
const shortText = value => value?.length > infoLimit ? value.slice(0, infoLimit) + '…' : text(value);
const simpleTypes = {
  7: 'SMALLINT', 8: 'INTEGER', 9: 'QUAD', 10: 'FLOAT', 12: 'DATE', 13: 'TIME', 14: 'CHAR',
  16: 'BIGINT', 23: 'BOOLEAN', 24: 'DECFLOAT(16)', 25: 'DECFLOAT(34)', 26: 'INT128', 27: 'DOUBLE PRECISION',
  28: 'TIME WITH TIME ZONE', 29: 'TIMESTAMP WITH TIME ZONE', 35: 'TIMESTAMP', 37: 'VARCHAR', 40: 'CSTRING', 261: 'BLOB',
};
function fieldType(code, sub, precision, scale, length) {
  if ((sub === 1 || sub === 2) && [7, 8, 16, 26].includes(code)) {
    return (sub === 1 ? 'NUMERIC' : 'DECIMAL') + '(' + precision + ', ' + Math.abs(scale || 0) + ')';
  }
  if ([14, 37, 40].includes(code)) return simpleTypes[code] + '(' + length + ')';
  if (code === 261) return 'BLOB SUB_TYPE ' + (sub === 1 ? 'TEXT' : sub || 0);
  return simpleTypes[code] ?? 'Tipo ' + code;
}
function section(key, label, columns, rows, truncated = false) {
  return { key, label, grid: { columns, rows: rows.map(row => row.map(text)), truncated } };
}
function sourceSection(label, data, note) {
  const source = text(data) ?? '';
  const limited = source.length > sourceLimit;
  return {
    key: label === 'DDL' ? 'ddl' : 'source', label, source: limited ? source.slice(0, sourceLimit) : source,
    note: [note, limited ? 'Trecho limitado a 65.536 caracteres.' : null].filter(Boolean).join(' '),
  };
}
// Metadata BLOBs can exceed Firebird's VARCHAR limit. Fetch consecutive text segments
// inside the same snapshot, preserving whitespace and measuring offsets in characters.
async function storedSource(query, field, selection, name) {
  const chunkLength = 4000;
  const sql = 'SELECT CAST(SUBSTRING(' + field + ' FROM CAST(? AS INTEGER) FOR ' + chunkLength + ') AS VARCHAR(' + chunkLength + ') CHARACTER SET UTF8) ' + selection;
  let offset = 1;
  let source = '';
  while (source.length <= sourceLimit) {
    const [[chunk]] = (await query(sql, [offset, name], 1)).rows;
    if (!chunk) break;
    source += chunk;
    if (Array.from(chunk).length < chunkLength) break;
    offset += chunkLength;
  }
  return source;
}
const fieldProperties = 'f.RDB$FIELD_TYPE, f.RDB$FIELD_SUB_TYPE, f.RDB$FIELD_PRECISION, f.RDB$FIELD_SCALE, COALESCE(f.RDB$CHARACTER_LENGTH, f.RDB$FIELD_LENGTH)';

async function relationFields(query, name) {
  const { rows, truncated } = await query('SELECT r.RDB$FIELD_NAME, ' + fieldProperties + ', cs.RDB$CHARACTER_SET_NAME, ' +
    'COALESCE(r.RDB$NULL_FLAG, f.RDB$NULL_FLAG, 0), r.RDB$FIELD_SOURCE, ' + asText('r.RDB$DEFAULT_SOURCE') + ', ' +
    asText('f.RDB$COMPUTED_SOURCE') + ', f.RDB$DIMENSIONS, r.RDB$IDENTITY_TYPE, ' +
    'CASE WHEN f.RDB$COMPUTED_BLR IS NULL THEN 0 ELSE 1 END, ' +
    'CASE WHEN r.RDB$DEFAULT_VALUE IS NOT NULL OR f.RDB$DEFAULT_VALUE IS NOT NULL THEN 1 ELSE 0 END, ' +
    'CASE WHEN EXISTS (SELECT 1 FROM RDB$RELATION_CONSTRAINTS c JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME=c.RDB$INDEX_NAME ' +
    "WHERE c.RDB$RELATION_NAME=r.RDB$RELATION_NAME AND c.RDB$CONSTRAINT_TYPE='PRIMARY KEY' AND s.RDB$FIELD_NAME=r.RDB$FIELD_NAME) THEN 1 ELSE 0 END, " +
    'co.RDB$COLLATION_NAME ' +
    'FROM RDB$RELATION_FIELDS r JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=r.RDB$FIELD_SOURCE ' +
    'LEFT JOIN RDB$CHARACTER_SETS cs ON cs.RDB$CHARACTER_SET_ID=f.RDB$CHARACTER_SET_ID ' +
    'LEFT JOIN RDB$COLLATIONS co ON co.RDB$CHARACTER_SET_ID=f.RDB$CHARACTER_SET_ID ' +
    'AND co.RDB$COLLATION_ID=COALESCE(r.RDB$COLLATION_ID,f.RDB$COLLATION_ID,0) ' +
    'WHERE r.RDB$RELATION_NAME=? ORDER BY r.RDB$FIELD_POSITION', [name], 4096);
  if (truncated) throw Object.assign(new Error('Column limit'), { workerCode: 19 });
  return rows.map(([raw, code, sub, precision, scale, length, charset, required, domain, defaultSource, computed, dimensions, identity, calculated, hasDefault, primary, collation]) => ({
    name: raw.trimEnd(), code, sub, length, type: fieldType(code, sub, precision, scale, length), charset: text(charset), required: Boolean(required),
    collation: text(collation),
    calculated: Boolean(calculated), hasDefault: Boolean(hasDefault), primary: Boolean(primary),
    domain: text(domain), defaultSource: shortText(defaultSource), computed: shortText(computed), dimensions, identity,
  }));
}

function comparable(field) {
  // Binary/array previews are markers, and floating-point text can be rounded.
  return !field.dimensions && field.charset !== 'OCTETS' && field.name !== '__proto__' &&
    [7, 8, 12, 13, 14, 16, 23, 26, 35, 37].includes(field.code);
}

function tableField(field) {
  return { name: field.name, primary: field.primary, required: field.required, computed: field.calculated,
    identity: field.identity != null, identityAlways: field.identity === 0, hasDefault: field.hasDefault,
    editable: comparable(field) && !field.calculated && field.identity == null };
}

function previewValue(field) {
  const id = sqlIdentifier(field.name);
  // Binary payloads and arrays never enter IPC. Numeric values are formatted by Firebird to avoid JS float rounding.
  if (field.dimensions || field.charset === 'OCTETS' || field.code === 261 && field.sub !== 1) {
    const marker = field.dimensions ? '[Array]' : '[Binário]';
    return 'CASE WHEN ' + id + " IS NULL THEN CAST(NULL AS VARCHAR(12)) ELSE '" + marker + "' END";
  }
  if ([14, 37, 40, 261].includes(field.code)) {
    return 'CAST(SUBSTRING(' + id + ' FROM 1 FOR 513) AS VARCHAR(513) CHARACTER SET UTF8)';
  }
  return 'TRIM(CAST(' + id + ' AS VARCHAR(128) CHARACTER SET UTF8))';
}

async function relation(query, object, fields) {
  const sections = [section('columns', 'Colunas', ['Nome', 'Tipo', 'Aceita nulo', 'Charset', 'Domínio', 'Padrão'], fields.map(field => [
    field.name, field.type + (field.dimensions ? ' [Array]' : ''), yesNo(!field.required), field.charset,
    field.domain?.startsWith('RDB$') ? null : field.domain, field.defaultSource,
  ]))];
  if (object.kind === 'table') {
    const indices = await query('SELECT i.RDB$INDEX_NAME, s.RDB$FIELD_NAME, s.RDB$FIELD_POSITION + 1, i.RDB$UNIQUE_FLAG, i.RDB$INDEX_INACTIVE ' +
      'FROM RDB$INDICES i LEFT JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME=i.RDB$INDEX_NAME ' +
      'WHERE i.RDB$RELATION_NAME=? ORDER BY i.RDB$INDEX_NAME,s.RDB$FIELD_POSITION', [object.name]);
    sections.push(section('indexes', 'Índices', ['Índice', 'Coluna', 'Posição', 'Único', 'Ativo'], indices.rows.map(([name,col,pos,unique,inactive]) =>
      [name, col, pos, yesNo(unique), yesNo(!inactive)]), indices.truncated));
    const constraints = await query('SELECT c.RDB$CONSTRAINT_NAME,c.RDB$CONSTRAINT_TYPE,s.RDB$FIELD_NAME,t.RDB$RELATION_NAME,f.RDB$FIELD_NAME ' +
      'FROM RDB$RELATION_CONSTRAINTS c LEFT JOIN RDB$INDEX_SEGMENTS s ON s.RDB$INDEX_NAME=c.RDB$INDEX_NAME ' +
      'LEFT JOIN RDB$REF_CONSTRAINTS rc ON rc.RDB$CONSTRAINT_NAME=c.RDB$CONSTRAINT_NAME ' +
      'LEFT JOIN RDB$RELATION_CONSTRAINTS t ON t.RDB$CONSTRAINT_NAME=rc.RDB$CONST_NAME_UQ ' +
      'LEFT JOIN RDB$INDEX_SEGMENTS f ON f.RDB$INDEX_NAME=t.RDB$INDEX_NAME AND f.RDB$FIELD_POSITION=s.RDB$FIELD_POSITION ' +
      'WHERE c.RDB$RELATION_NAME=? ORDER BY c.RDB$CONSTRAINT_NAME,s.RDB$FIELD_POSITION', [object.name]);
    sections.push(section('constraints', 'Restrições', ['Nome', 'Tipo', 'Coluna', 'Tabela referenciada', 'Coluna referenciada'], constraints.rows, constraints.truncated));
  }
  const triggers = await query('SELECT RDB$TRIGGER_NAME,RDB$TRIGGER_SEQUENCE,RDB$TRIGGER_INACTIVE FROM RDB$TRIGGERS ' +
    'WHERE RDB$RELATION_NAME=? AND COALESCE(RDB$SYSTEM_FLAG,0)=0 ORDER BY RDB$TRIGGER_SEQUENCE,RDB$TRIGGER_NAME', [object.name]);
  sections.push(section('triggers','Triggers',['Nome','Posição','Ativo'],triggers.rows.map(([name,pos,inactive]) => [name,pos,yesNo(!inactive)]),triggers.truncated));
  if (object.kind === 'view') {
    const source = await storedSource(query, 'RDB$VIEW_SOURCE', 'FROM RDB$RELATIONS WHERE RDB$RELATION_NAME=?', object.name);
    if (source) sections.push(sourceSection('DDL', 'CREATE VIEW ' + sqlIdentifier(object.name) + ' (' + fields.map(f => sqlIdentifier(f.name)).join(', ') + ') AS\n' + source,
      'Definição reconstruída a partir do SELECT armazenado no catálogo.'));
  } else {
    const definitions = fields.map(f => {
      const column = sqlIdentifier(f.name) + ' ';
      if (f.computed) return column + 'COMPUTED BY ' + f.computed;
      const type = f.domain && !f.domain.startsWith('RDB$') ? sqlIdentifier(f.domain) : f.type + (f.charset ? ' CHARACTER SET ' + sqlIdentifier(f.charset) : '');
      return column + type + (f.defaultSource ? ' ' + f.defaultSource : '') + (f.required ? ' NOT NULL' : '');
    });
    sections.push(sourceSection('DDL', 'CREATE TABLE ' + sqlIdentifier(object.name) + ' (\n  ' + definitions.join(',\n  ') + '\n);',
      'Prévia das colunas reconstruída do catálogo. Restrições, índices, collations, identidade e atributos especializados podem exigir cláusulas adicionais.'));
  }
  return sections;
}

async function routine(query, object) {
  const proc = object.kind === 'procedure';
  const base = proc ? 'PROCEDURE' : 'FUNCTION';
  const arg = proc ? 'p.RDB$PARAMETER_NAME' : 'p.RDB$ARGUMENT_NAME';
  const direction = proc ? 'p.RDB$PARAMETER_TYPE' : 'CASE WHEN p.RDB$ARGUMENT_POSITION = a.RDB$RETURN_ARGUMENT THEN 1 ELSE 0 END';
  const pos = proc ? 'p.RDB$PARAMETER_NUMBER' : 'p.RDB$ARGUMENT_POSITION';
  const table = proc ? 'RDB$PROCEDURE_PARAMETERS' : 'RDB$FUNCTION_ARGUMENTS';
  const params = await query('SELECT ' + arg + ',' + direction + ',' + fieldProperties + ' FROM ' + table + ' p ' +
    'JOIN RDB$' + base + 'S a ON a.RDB$' + base + '_NAME=p.RDB$' + base + '_NAME AND a.RDB$PACKAGE_NAME IS NULL ' +
    'LEFT JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=p.RDB$FIELD_SOURCE ' +
    'WHERE p.RDB$' + base + '_NAME=? AND p.RDB$PACKAGE_NAME IS NULL ORDER BY ' + (proc ? 'p.RDB$PARAMETER_TYPE,' : '') + pos, [object.name]);
  const sections = [section('parameters','Parâmetros',['Nome','Direção','Tipo'],params.rows.map(([name,dir,...type]) =>
    [name || (dir ? 'RETURNS' : null),dir ? 'Saída' : 'Entrada',type[0] == null ? null : fieldType(...type)]),params.truncated)];
  const source = await storedSource(query, 'RDB$' + base + '_SOURCE', 'FROM RDB$' + base + 'S WHERE RDB$' + base + '_NAME=? AND RDB$PACKAGE_NAME IS NULL', object.name);
  if (source) sections.push(sourceSection('Fonte', source, 'Corpo PSQL armazenado no catálogo.'));
  return sections;
}

async function other(query, object) {
  const sections = [];
  const properties = rows => sections.push(section('properties','Propriedades',['Propriedade','Valor'],rows));
  switch (object.kind) {
    case 'trigger': {
      const [[relation, type, pos, inactive]] = (await query('SELECT RDB$RELATION_NAME,TRIM(CAST(RDB$TRIGGER_TYPE AS VARCHAR(30))),RDB$TRIGGER_SEQUENCE,RDB$TRIGGER_INACTIVE' +
        ' FROM RDB$TRIGGERS WHERE RDB$TRIGGER_NAME=?',[object.name])).rows;
      const events = {1:'BEFORE INSERT',2:'AFTER INSERT',3:'BEFORE UPDATE',4:'AFTER UPDATE',5:'BEFORE DELETE',6:'AFTER DELETE',
        17:'BEFORE INSERT OR UPDATE',18:'AFTER INSERT OR UPDATE',25:'BEFORE INSERT OR DELETE',26:'AFTER INSERT OR DELETE',
        27:'BEFORE UPDATE OR DELETE',28:'AFTER UPDATE OR DELETE',113:'BEFORE INSERT OR UPDATE OR DELETE',114:'AFTER INSERT OR UPDATE OR DELETE',
        8192:'ON CONNECT',8193:'ON DISCONNECT',8194:'ON TRANSACTION START',8195:'ON TRANSACTION COMMIT',8196:'ON TRANSACTION ROLLBACK'};
      properties([['Tabela ou view',relation],['Evento',events[type] ?? 'Tipo Firebird ' + type],['Posição',pos],['Ativo',yesNo(!inactive)]]);
      const source = await storedSource(query, 'RDB$TRIGGER_SOURCE', 'FROM RDB$TRIGGERS WHERE RDB$TRIGGER_NAME=?', object.name);
      if (source) sections.push(sourceSection('Fonte',source,'Corpo do trigger armazenado no catálogo.'));
      break;
    }
    case 'sequence': {
      const [[initial,increment]] = (await query('SELECT CAST(RDB$INITIAL_VALUE AS VARCHAR(40)), RDB$GENERATOR_INCREMENT FROM RDB$GENERATORS WHERE RDB$GENERATOR_NAME=?',[object.name])).rows;
      properties([['Valor inicial',initial],['Incremento',increment]]);
      break;
    }
    case 'domain': {
      const [[code,sub,precision,scale,length,required,defaultSource,checkSource]] = (await query('SELECT ' + fieldProperties + ',f.RDB$NULL_FLAG,' + asText('f.RDB$DEFAULT_SOURCE') + ',' +
        asText('f.RDB$VALIDATION_SOURCE') + ' FROM RDB$FIELDS f WHERE f.RDB$FIELD_NAME=?',[object.name])).rows;
      properties([['Tipo',fieldType(code,sub,precision,scale,length)],['Aceita nulo',yesNo(!required)],['Padrão',shortText(defaultSource)],['Validação',shortText(checkSource)]]);
      break;
    }
    case 'exception': {
      const [[message]] = (await query('SELECT RDB$MESSAGE FROM RDB$EXCEPTIONS WHERE RDB$EXCEPTION_NAME=?',[object.name])).rows;
      properties([['Mensagem',message]]);
      break;
    }
    case 'index': {
      const [[owner,unique,inactive,desc]] = (await query('SELECT RDB$RELATION_NAME,RDB$UNIQUE_FLAG,RDB$INDEX_INACTIVE,RDB$INDEX_TYPE FROM RDB$INDICES WHERE RDB$INDEX_NAME=?',[object.name])).rows;
      properties([['Tabela',owner],['Único',yesNo(unique)],['Ativo',yesNo(!inactive)],['Ordem',desc ? 'Descendente' : 'Ascendente']]);
      const fields = await query('SELECT RDB$FIELD_NAME, RDB$FIELD_POSITION+1 FROM RDB$INDEX_SEGMENTS WHERE RDB$INDEX_NAME=? ORDER BY RDB$FIELD_POSITION',[object.name]);
      sections.push(section('columns','Colunas',['Nome','Posição'],fields.rows,fields.truncated));
      const source = await storedSource(query, 'RDB$EXPRESSION_SOURCE', 'FROM RDB$INDICES WHERE RDB$INDEX_NAME=?', object.name);
      if (source) sections.push(sourceSection('Fonte',source,'Expressão de indexação armazenada no catálogo.'));
      break;
    }
    case 'role': {
      const [[owner]] = (await query('SELECT RDB$OWNER_NAME FROM RDB$ROLES WHERE RDB$ROLE_NAME=?',[object.name])).rows;
      properties([['Proprietário',owner]]);
      const grants = await query('SELECT RDB$USER,RDB$GRANTOR,RDB$GRANT_OPTION FROM RDB$USER_PRIVILEGES WHERE RDB$RELATION_NAME=? AND RDB$PRIVILEGE=? ORDER BY RDB$USER',[object.name,'M']);
      sections.push(section('members','Membros',['Usuário ou role','Concedido por','Pode conceder'],grants.rows.map(([name,grantor,opt]) => [name,grantor,yesNo(opt)]),grants.truncated));
      break;
    }
  }
  return sections;
}

async function readObjectDetail(query, object) {
  if (['table', 'view'].includes(object.kind)) {
    const fields = await relationFields(query, object.name);
    const sections = await relation(query, object, fields);
    return { ...object, sections, ...(object.kind === 'table' ? { tableFields: fields.map(tableField) } : {}) };
  }
  const sections = ['procedure','function'].includes(object.kind) ? await routine(query, object) : await other(query, object);
  return { ...object, sections };
}

module.exports = { readObjectDetail, relationFields, sqlIdentifier, previewValue, storedSource, sourceLimit, fieldProperties, fieldType, tableField, comparable };
