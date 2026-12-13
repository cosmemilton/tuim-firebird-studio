'use strict';

const { createHash } = require('node:crypto');
const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const { issue, ident } = require('./firebird-catalog-types.cjs');
const { fieldType, storedSource } = require('./firebird-catalog-objects.cjs');
const { body, declarations, defaultSql, signature, splitSource, word } = require('./firebird-catalog-proc-psql.cjs');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => value == null ? null : value.trimEnd();
const empty = () => ({inputs:[], outputs:[], declarations:'', body:'BEGIN\n  \nEND'});
const normalize = raw => raw.replace(/\r\n?/g, '\n');
const preserve = (old, value) => old && normalize(old) === normalize(value) ? old : value;
const shortBlob = (field,size=8191) => 'CAST(SUBSTRING(' + field + ' FROM 1 FOR ' + size + ') AS VARCHAR(' + size + ') CHARACTER SET UTF8)';

async function rows(query, sql, name, limit = 5000) {
  const result = await query(sql, Array.isArray(name) ? name : [name], limit);
  if (result.truncated) issue('O catálogo da procedure ultrapassou o limite seguro. Nenhuma alteração foi aplicada.');
  return result.rows;
}

function parameter(row) {
  const [direction, position, rawName, mechanism, source, relation, column, required, defaultSource, hasDefault,
    code, sub, precision, scale, length, charset, dimensions, segment, collateId, collate, comment] = row;
  const domain = text(source);
  if (![0,1].includes(direction) || ![0,1,null].includes(mechanism) || !domain || dimensions ||
      Boolean(relation) !== Boolean(column) || collateId != null && !collate ||
      comment?.length >= 4000 || defaultSource?.length >= 8191)
    issue('Parâmetros especiais, incompletos ou extensos demais. A edição foi bloqueada.');
  let type;
  if (relation) {
    if (mechanism !== 1) issue('Não foi possível confirmar TYPE OF COLUMN.');
    type = 'TYPE OF COLUMN ' + ident(text(relation)) + '.' + ident(text(column));
  } else if (!/^RDB\$\d+$/.test(domain)) {
    type = (mechanism === 1 ? 'TYPE OF ' : '') + ident(domain);
  } else {
    if (mechanism === 1) issue('O domínio de um parâmetro TYPE OF não foi identificado.');
    type = fieldType(code,sub,precision,scale,length);
    if (code === 261 && segment) type += ' SEGMENT SIZE ' + segment;
    if ((code === 14 || code === 37 || code === 261 && sub === 1) && charset)
      type += ' CHARACTER SET ' + ident(text(charset));
  }
  if (collateId != null) type += ' COLLATE ' + ident(text(collate));
  if (Boolean(hasDefault) !== (defaultSource != null)) issue('A origem do padrão de um parâmetro não está disponível.');
  // SQL NULL, the empty string literal and the absence of a default are distinct.
  const defaultValue = defaultSource == null ? null :
    defaultSql(defaultSource.replace(/^\s*(?:=|DEFAULT\b)\s*/i, ''));
  const param = { name:text(rawName), type, notNull:!!required, defaultValue };
  // Ignore generated RDB$<n> names: they can change during ALTER. Retain
  // effective field descriptors as well as the declared type and comment.
  const contract = {
    direction, position, param,
    physical:digest([mechanism ?? 0,code,sub,precision,scale,length,text(charset),segment,collateId]),
    description:comment == null ? null : digest(comment),
  };
  return {param, contract};
}

async function readParameters(query, name) {
  return rows(query,`
    SELECT p.RDB$PARAMETER_TYPE,p.RDB$PARAMETER_NUMBER,p.RDB$PARAMETER_NAME,
      p.RDB$PARAMETER_MECHANISM,p.RDB$FIELD_SOURCE,p.RDB$RELATION_NAME,p.RDB$FIELD_NAME,
      p.RDB$NULL_FLAG,${shortBlob('p.RDB$DEFAULT_SOURCE')},
      CASE WHEN p.RDB$DEFAULT_VALUE IS NULL THEN 0 ELSE 1 END,
      f.RDB$FIELD_TYPE,f.RDB$FIELD_SUB_TYPE,f.RDB$FIELD_PRECISION,f.RDB$FIELD_SCALE,
      COALESCE(f.RDB$CHARACTER_LENGTH,f.RDB$FIELD_LENGTH),cs.RDB$CHARACTER_SET_NAME,f.RDB$DIMENSIONS,
      f.RDB$SEGMENT_LENGTH,p.RDB$COLLATION_ID,co.RDB$COLLATION_NAME,${shortBlob('p.RDB$DESCRIPTION',4000)}
    FROM RDB$PROCEDURE_PARAMETERS p JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=p.RDB$FIELD_SOURCE
    LEFT JOIN RDB$CHARACTER_SETS cs ON cs.RDB$CHARACTER_SET_ID=f.RDB$CHARACTER_SET_ID
    LEFT JOIN RDB$COLLATIONS co ON co.RDB$CHARACTER_SET_ID=f.RDB$CHARACTER_SET_ID
      AND co.RDB$COLLATION_ID=p.RDB$COLLATION_ID
    WHERE p.RDB$PROCEDURE_NAME=? AND p.RDB$PACKAGE_NAME IS NULL
    ORDER BY p.RDB$PARAMETER_TYPE,p.RDB$PARAMETER_NUMBER`,name,512);
}

async function dependencies(query, name) {
  const uses = await rows(query,`SELECT RDB$DEPENDED_ON_TYPE,RDB$DEPENDED_ON_NAME,RDB$FIELD_NAME
    FROM RDB$DEPENDENCIES WHERE RDB$DEPENDENT_TYPE=5 AND RDB$DEPENDENT_NAME=? ORDER BY 1,2,3`,name);
  const usedBy = await rows(query,`SELECT RDB$DEPENDENT_TYPE,RDB$DEPENDENT_NAME,RDB$FIELD_NAME
    FROM RDB$DEPENDENCIES WHERE RDB$DEPENDED_ON_TYPE=5 AND RDB$DEPENDED_ON_NAME=? ORDER BY 1,2,3`,name);
  const map = direction => ([kind,object,column])=>({kind,object:text(object),column:text(column),direction});
  return [...uses.map(map('uses')), ...usedBy.map(map('usedBy'))];
}

const procedureWhere = ' FROM RDB$PROCEDURES WHERE RDB$PROCEDURE_NAME=? AND RDB$PACKAGE_NAME IS NULL';

async function snapshot({query}, operation, name, audit = false) {
  if (operation !== 'create' && operation !== 'alter') issue('Escolha criar ou editar a procedure.');
  const [[version,dialect,user,role,databaseId]] = (await query(
    "SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION'),MON$SQL_DIALECT,CURRENT_USER,CURRENT_ROLE,MON$DATABASE_NAME FROM MON$DATABASE",[],1)).rows;
  const scope = [version,dialect,user,role,databaseId];
  const draft = empty();
  const result = {version,draft,locals:[],dependencies:[],base:digest([scope,operation])};
  if (!/^3\./.test(version) || dialect !== 3) {
    result.readOnly = 'A edição é homologada apenas no Firebird 3 em dialeto 3. No Firebird 4 e 5, SQL SECURITY deve ser preservado.';
    return result;
  }
  if (operation === 'create') return result;
  ident(name);
  const [record] = await rows(query,`SELECT RDB$PROCEDURE_NAME,RDB$PROCEDURE_ID,RDB$OWNER_NAME,
    RDB$PROCEDURE_TYPE,RDB$PROCEDURE_INPUTS,RDB$PROCEDURE_OUTPUTS,RDB$VALID_BLR,
    RDB$ENGINE_NAME,RDB$ENTRYPOINT,RDB$SYSTEM_FLAG` + procedureWhere,name,1);
  if (!record || text(record[0]) !== name || record[9]) issue('Selecione uma procedure avulsa do catálogo.');
  const [,id,owner,kind,inputs,outputs,valid,engine,entry] = record;
  result.dependencies = await dependencies(query,name);
  if (engine || entry) {
    result.readOnly = 'Procedures externas não podem ser alteradas neste editor.';
    return result;
  }
  const source = await storedSource(query,'RDB$PROCEDURE_SOURCE',procedureWhere,name);
  const params = await readParameters(query,name);
  // Grants ON the procedure and privileges granted TO it are both part of ALTER.
  const grants = await rows(query,`SELECT RDB$USER,RDB$GRANTOR,RDB$PRIVILEGE,RDB$GRANT_OPTION,RDB$FIELD_NAME,RDB$USER_TYPE,
      RDB$OBJECT_TYPE,RDB$RELATION_NAME
    FROM RDB$USER_PRIVILEGES WHERE (RDB$RELATION_NAME=? AND RDB$OBJECT_TYPE=5)
      OR (RDB$USER=? AND RDB$USER_TYPE=5) ORDER BY 1,2,3,4,5,6,7,8`,[name,name]);
  // The client receives only digests, never credentials, paths, grants or system IDs.
  result.base = digest([scope,record,source,params,result.dependencies,grants]);
  draft.body = source;
  try {
    if (!source || Buffer.byteLength(source) > 64000 || valid === 0 || ![1,2].includes(kind))
      issue('Corpo indisponível, acima de 64 KB, incompatível ou inválido. A edição foi bloqueada.');
    const contract = [];
    for (const row of params) {
      const {param,contract:descriptor} = parameter(row);
      const group = row[0] === 0 ? draft.inputs : draft.outputs;
      if (group.length !== row[1]) issue('A posição de um parâmetro não pôde ser verificada.');
      group.push(param);
      contract.push(descriptor);
    }
    if (draft.inputs.length !== (inputs || 0) || draft.outputs.length !== (outputs || 0))
      issue('A assinatura está incompleta no catálogo. Edição bloqueada.');
    signature(draft);
    Object.assign(draft,splitSource(source,result.locals));
    if (body(draft.body) !== (kind === 1)) issue('Não foi possível preservar o modo de execução desta procedure.');
    if (audit) {
      result.identity = digest([id,owner,kind,grants,result.dependencies.filter(d=>d.direction==='usedBy')]);
      result.parameters = contract;
    }
  } catch (error) {
    if (!error.schemaIssue) throw error;
    result.readOnly = error.message;
  }
  return result;
}

function build(operation, name, draft, original) {
  const creating = operation === 'create';
  if (!creating && operation !== 'alter') issue('Operação de procedure inválida.');
  if (creating && (!word.test(name) || name.startsWith('RDB$')))
    issue('Use um nome simples de até 31 caracteres, em maiúsculas, para a nova procedure.');
  const header = signature(draft,creating,original);
  const local = preserve(original?.declarations,draft.declarations);
  const code = preserve(original?.body,draft.body);
  const locals = declarations(local);
  if (!creating && local !== original.declarations) {
    // Inline comments may carry information the field editor cannot express.
    // Enforce the same protection for a draft received directly by the action.
    const intact = new Set(locals.map(row => local.slice(row.start,row.end)));
    for (const row of declarations(original.declarations)) {
      if (row.hasComments && !intact.has(original.declarations.slice(row.start,row.end)))
        issue('Preserve integralmente a variável com comentário interno.');
    }
  }
  const selectable = body(code);
  if (selectable && !draft.outputs.length) issue('SUSPEND exige pelo menos um parâmetro de saída.');
  if (!creating && body(original.body) !== selectable)
    issue('Não é permitido mudar entre procedure executável e selecionável. Preserve o uso de SUSPEND.');
  const gap = local && !/[\r\n\t ]$/.test(local) ? '\n' : '';
  const source = (local + gap + code).replace(/^[\r\n\t ]+|[\r\n\t ]+$/g,'');
  // A trailing single-line comment in the declarations must not absorb BEGIN.
  const parsed = splitSource(source);
  if (!creating && local === original.declarations && parsed.declarations !== local)
    issue('A formatação original das declarações não pode ser preservada. Edição bloqueada.');
  if (parsed.body !== code.replace(/[\r\n\t ]+$/g,'').replace(/^[\r\n\t ]+/g,''))
    issue('Confira os espaços e comentários na transição entre declarações e corpo.');
  const ddl = (creating ? 'CREATE' : 'ALTER') + ' PROCEDURE ' + ident(name) + header + '\nAS\n' + source;
  if (Buffer.byteLength(ddl)>64000) issue('O DDL gerado ultrapassa 64 KB.');
  return {ddl,source,signatureChanged:!creating && signature(original) !== header};
}

// Operate only on declarations already checked by build(). Never interpolate
// these tokens into a query. Keep quoted identifiers distinct from keywords.
function typeTokens(source) {
  return (source.match(/--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|[a-zA-Z0-9_$]+|[(),.;]/g) || [])
    .filter(t=>!t.startsWith('--') && !t.startsWith('/*'))
    .map(t=>/^['"]/.test(t) ? t : t.toUpperCase());
}
const unquote = s => s.startsWith('"') ? s.slice(1,-1).replaceAll('""','"') : s;
const builtins = new Set(['SMALLINT','INTEGER','INT','BIGINT','BOOLEAN','FLOAT','DOUBLE','DATE',
  'TIME','TIMESTAMP','VARCHAR','CHAR','BLOB','NUMERIC','DECIMAL']);

async function declaredContract({query}, draft) {
  const refs = new Map();
  function remember(tokens, i) {
    if (builtins.has(tokens[i])) return;
    const ref = tokens[i] !== 'TYPE' ? [unquote(tokens[i])] :
      tokens[i+2] === 'COLUMN' ? [unquote(tokens[i+3]),unquote(tokens[i+5])] : [unquote(tokens[i+2])];
    refs.set(JSON.stringify(ref),ref);
  }
  // Locals can independently rely on a domain or column. Ignore lookalike
  // declarations inside literals, delimited names and comments.
  const locals = typeTokens(draft.declarations);
  for (let i=0; i<locals.length; i++) {
    if (locals[i] === 'DECLARE') remember(locals, i + (locals[i+1] === 'VARIABLE' ? 3 : 2));
  }

  const [[databaseCharset]] = (await query('SELECT RDB$CHARACTER_SET_NAME FROM RDB$DATABASE',[],1)).rows;
  function descriptor(p) {
    const t = typeTokens(p.type);
    remember(t,0);
    // Firebird expands aliases and implicit defaults in the catalog.
    if (t[0] === 'INT') t[0] = 'INTEGER';
    if (['NUMERIC','DECIMAL'].includes(t[0]) && t[3] === ')') t.splice(3,0,',','0');
    if (t[0] === 'BLOB') {
      if (t[1] !== 'SUB_TYPE') t.splice(1,0,'SUB_TYPE','0');
      if (t[2] === 'BINARY') t[2] = '0';
      if (t[2] === '1') t[2] = 'TEXT';
      if (t[3] !== 'SEGMENT') t.splice(3,0,'SEGMENT','SIZE','80');
    }
    if ((['VARCHAR','CHAR'].includes(t[0]) || (t[0] === 'BLOB' && t[2] === 'TEXT')) &&
        !t.includes('CHARACTER')) {
      t.splice(t.includes('COLLATE') ? t.indexOf('COLLATE') : t.length, 0, 'CHARACTER','SET',text(databaseCharset) || 'NONE');
    }
    return [p.name, t.map(unquote), p.notNull, p.defaultValue?.trim() ?? null];
  }
  const inputs = draft.inputs.map(descriptor), outputs = draft.outputs.map(descriptor);
  if (refs.size > 128) issue('A procedure depende de mais de 128 tipos distintos. Não foi possível verificar todos.');
  const resolved = [];
  for (const ref of refs.values()) {
    const column = ref.length === 2;
    const values = await rows(query, 'SELECT f.RDB$FIELD_NAME,f.RDB$FIELD_TYPE,f.RDB$FIELD_SUB_TYPE,' +
      'f.RDB$FIELD_LENGTH,f.RDB$CHARACTER_LENGTH,f.RDB$FIELD_PRECISION,f.RDB$FIELD_SCALE,' +
      'f.RDB$CHARACTER_SET_ID,f.RDB$COLLATION_ID,f.RDB$NULL_FLAG,f.RDB$DIMENSIONS,f.RDB$SEGMENT_LENGTH,' +
      shortBlob('f.RDB$DEFAULT_SOURCE',4000) + ',' + shortBlob('f.RDB$VALIDATION_SOURCE',4000) +
      (column ? ',r.RDB$FIELD_ID,r.RDB$COLLATION_ID,r.RDB$NULL_FLAG FROM RDB$RELATION_FIELDS r ' +
        'JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=r.RDB$FIELD_SOURCE WHERE r.RDB$RELATION_NAME=? AND r.RDB$FIELD_NAME=?'
        : ' FROM RDB$FIELDS f WHERE f.RDB$FIELD_NAME=?'),ref,1);
    const row = values[0];
    if (!row || row[10] || row[12]?.length >= 4000 || row[13]?.length >= 4000)
      issue('Não foi possível conferir integralmente o domínio ou a coluna de referência.');
    resolved.push([ref,row]);
  }
  return digest([inputs,outputs,resolved]);
}

// A description belongs to the named parameter, even if its index changes.
// Without a stable identifier a rename cannot safely transfer that metadata.
function retainedAttributes(current, draft) {
  const next = [draft.inputs,draft.outputs];
  const prior = current.parameters ?? [];
  if (prior.some(({direction,param,description})=>description !== null &&
      !next[direction].some(p=>p.name===param.name)))
    issue('Não é seguro remover, renomear ou mudar a direção de um parâmetro com descrição. Preserve o nome e a direção para manter o comentário.');
  return next.flatMap((params,direction)=>params.map(p=>{
    const old = prior.find(entry=>entry.direction===direction && entry.param.name===p.name);
    return {
      direction, name:p.name, description:old?.description ?? null,
      physical:old?.param.type === p.type ? old.physical : null,
    };
  }));
}

async function review(operations,request) {
  const {table:name,operation,base,draft} = request;
  const current = await snapshot(operations,operation,name,true);
  if (current.readOnly) issue(current.readOnly);
  if (current.base !== base) issue('A procedure, seu contrato ou as dependências mudaram. Atualize e revise novamente.');
  const creating = operation === 'create';
  if (creating && (await rows(operations.query,'SELECT RDB$PROCEDURE_NAME' + procedureWhere,name,1)).length)
    issue('Já existe uma procedure com este nome. Abra o objeto para editar.');
  const {ddl,source,signatureChanged} = build(operation,name,draft,creating ? null : current.draft);
  if (signatureChanged && current.dependencies.some(d=>d.direction==='usedBy'))
    issue('Há objetos que dependem desta procedure. Preserve a assinatura ou crie outra procedure para o novo contrato.');
  const retained = retainedAttributes(current,draft);
  const before = creating ? '' : build('alter',name,current.draft,current.draft).ddl;
  if (before === ddl) issue('A definição não foi alterada.');
  try {
    // PREPARE only: no DDL triggers or procedure body can run during review.
    await operations.prepareDdl(ddl);
  } catch (error) {
    if (error.workerCode && error.workerCode !== 24) throw error;
    issue('O Firebird não conseguiu preparar a procedure. Verifique a sintaxe, os tipos, as referências e as permissões.');
  }
  const result = {before,after:ddl,ddl,dependencies:current.dependencies,signatureChanged};
  const contract = {identity:current.identity,retained,declared:await declaredContract(operations,draft)};
  return {...result,hash:digest([current.base,result,contract]),contract,source};
}

async function procedureRead(client,handle,request,charset,operations) {
  const attachment = new AttachmentImpl(client);
  attachment.attachmentHandle = handle;
  const tx = await attachment.startTransaction({accessMode:'READ_ONLY',isolation:'SNAPSHOT',waitMode:'NO_WAIT'});
  try {
    const op = operations(attachment,tx,charset);
    const result = request.task === 'procedure-snapshot'
      ? await snapshot(op,request.operation,request.table)
      : await review(op,request);
    delete result.contract;
    delete result.source;
    return result;
  } catch (error) {
    if (error.schemaIssue) return {issue:error.message};
    if (error.workerCode) throw error;
    throw Object.assign(new Error('Procedure metadata failed'),{workerCode:/permission|privilege|not granted/i.test(error.message)?16:18});
  } finally {await tx.rollback();}
}

async function applyProcedure(operations,request) {
  const fresh = await review(operations,request);
  if (fresh.hash !== request.reviewHash) issue('A revisão da procedure mudou. Revise novamente.');
  const affected = await operations.execute(fresh.ddl);
  // Check the uncommitted catalog. Any discrepancy forces rollback by mutate().
  const actual = await snapshot(operations,'alter',request.table,true);
  if (actual.readOnly || actual.draft.declarations + actual.draft.body !== fresh.source)
    issue('O catálogo resultante não preservou o código da procedure. Alteração revertida.');
  const {identity,retained,declared} = fresh.contract;
  if (request.operation === 'alter' && actual.identity !== identity)
    issue('A identidade, as permissões ou as dependências mudaram. Alteração revertida.');
  if (await declaredContract(operations,actual.draft) !== declared)
    issue('O catálogo resultante não preservou a assinatura ou os tipos revisados. Alteração revertida.');
  if (actual.parameters.length !== retained.length || retained.some((expected,i)=>{
    const found = actual.parameters[i];
    return found.direction !== expected.direction || found.param.name !== expected.name ||
      found.description !== expected.description || (expected.physical && expected.physical !== found.physical);
  })) issue('O Firebird não preservou a descrição ou os atributos de um parâmetro. Alteração revertida.');
  return affected;
}

module.exports = {procedureRead, applyProcedure, build, parameter, snapshot, review};
