'use strict';

const { issue, ident } = require('./firebird-catalog-types.cjs');
const reserved = new Set(['BEGIN','END','DECLARE','CURSOR','PROCEDURE','FUNCTION','EXTERNAL',
  'EXECUTE','BLOCK','STATEMENT','SET','TERM','GRANT','REVOKE','CREATE','DROP','ALTER','RECREATE',
  'NOT','NULL','DEFAULT','COLLATE','TYPE','COLUMN','AS','RETURNS','SUSPEND','AUTONOMOUS']);
const word = /^[A-Z][A-Z0-9_$]{0,30}$/;
const number = /^\d+$/;
const builtin = new Set(['SMALLINT','INTEGER','INT','BIGINT','FLOAT','DATE','TIME','TIMESTAMP','BOOLEAN']);

// Fail closed on unfamiliar lexical constructs. This is a boundary check,
// not a PSQL compiler: Firebird prepares the whole generated DDL afterwards.
function tokens(source, allowComments = false) {
  if (typeof source !== 'string' || !source.isWellFormed() || Buffer.byteLength(source) > 64000 ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\uFFFD]/.test(source))
    issue('Texto da procedure inválido, ilegível ou acima de 64 KB.');
  let i = 0;
  const result = [];
  while (i < source.length) {
    if (/[ \t\r\n]/.test(source[i])) { i++; continue; }
    const start = i;
    if (source.startsWith('--', i) || source.startsWith('/*', i)) {
      if (!allowComments) issue('Não inclua comentários nos tipos ou valores padrão.');
      if (source[i] === '-') {
        while (i < source.length && !/[\r\n]/.test(source[i])) i++;
      } else {
        const end = source.indexOf('*/', i + 2), nested = source.indexOf('/*', i + 2);
        if (end < 0 || (nested >= 0 && nested < end)) issue('Comentário incompleto ou aninhado na procedure.');
        i = end + 2;
      }
      continue;
    }
    const c = source[i++];
    if (c === "'" || c === '"') {
      let closed = false;
      while (i < source.length) {
        if (source[i++] !== c) continue;
        if (source[i] !== c) { closed = true; break; }
        i++;
      }
      if (!closed) issue('Feche as aspas da definição.');
    } else if (/[a-zA-Z0-9_$]/.test(c)) {
      while (i < source.length && /[a-zA-Z0-9_$]/.test(source[i])) i++;
      if (source[i] === "'" && /^(?:q|x|_.*)$/i.test(source.slice(start, i)))
        issue('Literais alternativos, hexadecimais ou com charset explícito não são suportados.');
    } else if (!'()[]=<>!+-*/^~|:.,;%'.includes(c)) issue('Símbolo ou marcador de parâmetro não suportado no PSQL.');
    const raw = source.slice(start, i);
    result.push({start, end:i, value:c === "'" || c === '"' ? raw : raw.toUpperCase()});
  }
  return result;
}

function identifier(value) {
  if (value?.startsWith('"')) return ident(value.slice(1,-1).replaceAll('""','"'));
  if (!value || !word.test(value) || reserved.has(value)) issue('Identificador inválido na declaração de tipo ou variável.');
  return value;
}

function parseType(values, local = false) {
  const v = [...values];
  let sql = v.shift(), text = false;
  if (sql === 'TYPE') {
    if (v.shift() !== 'OF') issue('Use TYPE OF domínio ou TYPE OF COLUMN tabela.campo.');
    if (v[0] === 'COLUMN') {
      v.shift();
      const relation = identifier(v.shift());
      if (v.shift() !== '.') issue('Use TYPE OF COLUMN tabela.campo.');
      sql = 'TYPE OF COLUMN ' + relation + '.' + identifier(v.shift());
    } else sql = 'TYPE OF ' + identifier(v.shift());
  } else if (sql === 'VARCHAR' || sql === 'CHAR') {
    if (v.shift() !== '(' || !number.test(v[0]) || +v[0] < 1 || +v[0] > 32767 || v[1] !== ')')
      issue('Informe o tamanho de CHAR ou VARCHAR entre parênteses.');
    sql += '(' + v.shift() + ')';
    v.shift();
    text = true;
  } else if (sql === 'NUMERIC' || sql === 'DECIMAL') {
    if (v.shift() !== '(') issue('Informe a precisão e a escala do tipo numérico.');
    const p = v.shift(), s = v[0] === ',' ? (v.shift(), v.shift()) : '0';
    if (!number.test(p) || +p < 1 || +p > 18 || !number.test(s) || +s > +p || v.shift() !== ')')
      issue('No Firebird 3 a precisão vai de 1 a 18 e a escala não pode excedê-la.');
    sql += '(' + p + ', ' + s + ')';
  } else if (sql === 'DOUBLE' && v[0] === 'PRECISION') {
    sql += ' ' + v.shift();
  } else if (sql === 'BLOB') {
    if (v[0] === 'SUB_TYPE') {
      v.shift();
      if (!['TEXT','BINARY','0','1'].includes(v[0])) issue('Subtipo BLOB não suportado.');
      text = ['TEXT','1'].includes(v[0]);
      sql += ' SUB_TYPE ' + v.shift();
    }
    if (v[0] === 'SEGMENT' && v[1] === 'SIZE' && number.test(v[2])) sql += ' ' + v.splice(0,3).join(' ');
  } else if (!builtin.has(sql)) {
    sql = identifier(sql);
  }
  if (text && v[0] === 'CHARACTER' && v[1] === 'SET') {
    v.splice(0,2);
    sql += ' CHARACTER SET ' + identifier(v.shift());
  }
  const notNull = local && v[0] === 'NOT' && v[1] === 'NULL';
  if (notNull) v.splice(0,2);
  const collate = v[0] === 'COLLATE' ? (v.shift(), ' COLLATE ' + identifier(v.shift())) : '';
  if (v.length) issue('Tipo incompleto ou não suportado. Não inclua outros comandos no tipo.');
  return {sql, collate, notNull};
}

function defaultSql(source) {
  if (typeof source !== 'string' || !source.trim() || Buffer.byteLength(source) > 8190)
    issue("Use um literal SQL como '' para texto vazio ou remova o padrão.");
  const values = tokens(source).map(t=>t.value);
  const s = source.trim();
  const length = values.length;
  if ((length === 1 && (values[0].startsWith("'") ||
      ['NULL','TRUE','FALSE','CURRENT_DATE','CURRENT_TIME','CURRENT_TIMESTAMP','CURRENT_USER','CURRENT_ROLE','USER'].includes(values[0]))) ||
      (length === 2 && ['TIME','TIMESTAMP','DATE'].includes(values[0]) && values[1].startsWith("'")) ||
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[Ee][+-]?\d+)?$/.test(s)) return s;
  issue('Padrão não suportado. Use um literal SQL ou valor de contexto simples.');
}

function signature(draft, creating = false, original) {
  const names = new Set();
  function group(params, out) {
    if (!Array.isArray(params) || params.length > 255) issue('Limite de 255 parâmetros por direção.');
    if (!params.length) return '';
    const existing = new Set(original?.[out ? 'outputs' : 'inputs'].map(p=>p.name));
    let optional = false;
    const declarations = params.map(p=>{
      if (!p || typeof p.notNull !== 'boolean' || typeof p.name !== 'string' ||
          ((creating || original) && !existing.has(p.name) && !word.test(p.name)))
        issue('Use nomes de parâmetros simples, em maiúsculas, com até 31 caracteres. Nomes delimitados só podem ser mantidos na mesma direção.');
      if (names.has(p.name)) issue('Os parâmetros precisam de nomes distintos.');
      names.add(p.name);
      const {sql,collate} = parseType(tokens(p.type).map(t=>t.value));
      if (p.defaultValue !== null) {
        if (out) issue('Parâmetros de saída não podem ter padrão.');
        optional = true;
      } else if (optional) issue('Os parâmetros de entrada com padrão devem ficar no fim.');
      return ident(p.name) + ' ' + sql + (p.notNull ? ' NOT NULL' : '') + collate +
        (p.defaultValue === null ? '' : ' = ' + defaultSql(p.defaultValue));
    });
    return (out ? '\nRETURNS' : '') + ' (\n  ' + declarations.join(',\n  ') + '\n)';
  }
  return group(draft.inputs, false) + group(draft.outputs, true);
}

// Offsets refer to the original JS string. Gaps outside [start,end) belong
// to the surrounding text, not the declaration edited in the list.
function declarations(source) {
  const list = tokens(source, true);
  const locals = [];
  let start = 0;
  while (start < list.length) {
    const first = start;
    while (start < list.length && list[start].value !== ';') start++;
    if (start === list.length) issue('Termine cada declaração de variável com ponto e vírgula.');
    const declaration = list.slice(first, start++);
    const v = declaration.map(t=>t.value);
    if (v[0] !== 'DECLARE' || v.some(w=>['CURSOR','PROCEDURE','FUNCTION','EXTERNAL'].includes(w)))
      issue('Somente DECLARE VARIABLE é suportado. Cursores e sub-rotinas exigem outro editor.');
    const name = v[1] === 'VARIABLE' ? 2 : 1;
    const variable = identifier(v[name]);
    const assignment = v.findIndex(t=>t === '=' || t === 'DEFAULT');
    const {sql, collate, notNull} = parseType(v.slice(name + 1, assignment < 0 ? undefined : assignment), true);
    const semicolon = list[start-1];
    const hasComments = declaration.some((t,i)=>/\S/.test(source.slice(t.end,(declaration[i+1] ?? semicolon).start)));
    let defaultValue = null;
    if (assignment >= 0) {
      const initializer = declaration.slice(assignment+1);
      // Remove comments from the display value only. Keep quoted literals
      // intact, including spaces, semicolons and comment-like text.
      const expression = initializer.map((t,i)=>{
        const gap = i ? source.slice(initializer[i-1].end,t.start) : '';
        return (/\S/.test(gap) ? ' ' : gap) + source.slice(t.start,t.end);
      }).join('');
      defaultValue = defaultSql(expression);
    }
    locals.push({start:declaration[0].start,end:semicolon.end,hasComments,
      param:{name:variable,type:sql+collate,notNull,defaultValue}});
  }
  return locals;
}

function body(source) {
  const list = tokens(source, true);
  if (list[0]?.value !== 'BEGIN' || list.at(-1)?.value !== 'END')
    issue('Informe um único bloco BEGIN … END, sem terminador ou SET TERM.');
  let depth = 0, parens = 0, suspend = false;
  for (let i = 0; i < list.length; i++) {
    const w = list[i].value;
    if (w === 'BEGIN' || w === 'CASE') depth++;
    if (w === 'END' && --depth === 0 && i !== list.length - 1)
      issue('Não inclua instruções após o END da procedure.');
    if (w === '(') parens++;
    if (w === ')' && --parens < 0) issue('Confira os parênteses do PSQL.');
    if (w === 'SUSPEND') suspend = true;
    if (['SET','DECLARE','CONNECT','EXTERNAL','AUTONOMOUS','DROP','CREATE','ALTER','RECREATE',
        'GRANT','REVOKE','COMMIT','ROLLBACK','CURSOR','BLOCK'].includes(w) ||
        (w === 'EXECUTE' && list[i+1]?.value !== 'PROCEDURE')) {
      if (w === 'SET' && !['TERM','TRANSACTION','GENERATOR','ROLE','STATISTICS'].includes(list[i+1]?.value)) continue;
      issue('DDL, SQL dinâmico, comandos externos, cursores ou controle de transação não são permitidos aqui.');
    }
  }
  if (depth !== 0 || parens !== 0) issue('Confira os blocos BEGIN/END, CASE e os parênteses do PSQL.');
  return suspend;
}

function splitSource(source, locals) {
  const start = tokens(source, true).find(t=>t.value === 'BEGIN')?.start;
  if (start == null) issue('O início do bloco PSQL não pôde ser identificado.');
  const local = source.slice(0, start);
  const parsed = declarations(local);
  if (locals) locals.push(...parsed);
  const code = source.slice(start);
  return {declarations:local, body:code};
}

module.exports = { body, declarations, defaultSql, signature, splitSource, word };
