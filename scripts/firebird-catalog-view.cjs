'use strict';

const { createHash } = require('node:crypto');
const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const { relationFields, sqlIdentifier, storedSource } = require('./firebird-catalog-objects.cjs');
const { issue, ident } = require('./firebird-catalog-types.cjs');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const limit = 32000;
const complete = (result, message) => {
  if (result.truncated) issue(message);
  return result.rows;
};

// Tokenize only to enforce one statement and preserve the catalog's CHECK OPTION.
// Firebird, not this lexer, decides whether the remaining SELECT is valid SQL.
function scan(input, old) {
  if (typeof input !== 'string' || !input.isWellFormed() || Buffer.byteLength(input) > limit ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input))
    issue('O SELECT está vazio, ultrapassa 32 KB ou contém caracteres inválidos.');
  const words = [], size = input.length;
  let i = 0, end = size, depth = 0, terminal = false;
  while (i < size) {
    if (/[ \t\r\n]/.test(input[i])) { i++; continue; }
    if (input.startsWith('--', i)) {
      while (i < size && input[i] !== '\n' && input[i] !== '\r') i++;
      continue;
    }
    if (input.startsWith('/*', i)) {
      const close = input.indexOf('*/', i + 2), nested = input.indexOf('/*', i + 2);
      if (close < 0 || nested >= 0 && nested < close) issue('Remova comentários SQL aninhados ou incompletos.');
      i = close + 2; continue;
    }
    if (terminal) issue('Informe somente um SELECT. Não inclua outros comandos.');
    const at = i;
    const c = input[i++];
    if (c === ';') {
      end = at; terminal = true; continue;
    }
    if (c === '?') issue('A definição da view não pode usar parâmetros.');
    if ((c === 'Q' || c === 'q') && input[i] === "'") {
      // Reject this alternate quoting format rather than risk tokenization drift.
      issue('Use aspas simples tradicionais para os textos do SELECT.');
    }
    if (c === "'" || c === '"') {
      let closed = false;
      while (i < size) {
        if (input[i++] !== c) continue;
        if (input[i] !== c) { closed = true; break; }
        i++;
      }
      if (!closed) issue('Verifique as aspas do SELECT.');
      words.push({word:'literal',at,depth});
      continue;
    }
    if (c === '(') { words.push({word:c,at,depth}); depth++; continue; }
    if (c === ')') { if (--depth < 0) issue('Verifique os parênteses do SELECT.'); words.push({word:c,at,depth}); continue; }
    if (/[A-Za-z0-9_$]/.test(c)) {
      while (i < size && /[A-Za-z0-9_$]/.test(input[i])) i++;
      words.push({word:input.slice(at,i).toUpperCase(),at,depth});
    } else words.push({word:c,at,depth});
  }
  if (depth !== 0 || !['SELECT','WITH'].includes(words[0]?.word) ||
      !words.some(t => t.word === 'SELECT' && t.depth === 0))
    issue('Informe o SELECT da view, sem CREATE, ALTER ou outro comando.');
  const last = words.slice(-3);
  const check = last.length === 3 && last.every(t=>t.depth===0) &&
    last.map(t=>t.word).join(' ') === 'WITH CHECK OPTION';
  if (check && !old) issue('WITH CHECK OPTION é preservado pelo editor; informe somente o SELECT.');
  if (words.some((t,j)=>
    t.word==='NEXT' && words[j+1]?.word==='VALUE' && words[j+2]?.word==='FOR' ||
    t.word==='GEN_ID' && words[j+1]?.word==='(' ||
    t.word==='FOR' && words[j+1]?.word==='UPDATE' ||
    t.word==='INTO' && t.depth===0))
    issue('A definição precisa ser uma consulta sem parâmetros, travas ou alteração de sequência.');
  return {select:input.slice(0,check ? last[0].at : end).trim(),check};
}

async function snapshot({query}, name) {
  if (typeof name!=='string' || !name.trim() || name.length>63) issue('Selecione uma view do catálogo.');
  const [[version, dialect, user, role, databaseId]] = (await query(
    "SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION'),MON$SQL_DIALECT,CURRENT_USER,CURRENT_ROLE,MON$DATABASE_NAME FROM MON$DATABASE",[],1)).rows;
  if (!/^[345]\./.test(version) || dialect !== 3) issue('O editor de views requer Firebird 3, 4 ou 5 em dialeto SQL 3.');
  ident(name,Number(version[0]));
  const [[actual, id, format, owner] = []] = (await query(
    'SELECT RDB$RELATION_NAME,RDB$RELATION_ID,RDB$FORMAT,RDB$OWNER_NAME FROM RDB$RELATIONS WHERE RDB$RELATION_NAME=? '+
    'AND RDB$VIEW_BLR IS NOT NULL AND COALESCE(RDB$SYSTEM_FLAG,0)=0',[name],1)).rows;
  if (actual?.trimEnd() !== name) issue('A view não está disponível. Atualize o catálogo.');
  const original = await storedSource(query,'RDB$VIEW_SOURCE','FROM RDB$RELATIONS WHERE RDB$RELATION_NAME=?',name);
  const {select,check}=scan(original,true);
  const fields = await relationFields(query,name);
  if (!fields.length || fields.some(f => f.dimensions || !f.name || f.name.includes('\uFFFD')))
    issue('Não foi possível verificar todas as colunas desta view.');
  const columns = fields.map(({name,type,charset,required,collation})=>({name,type,charset,required,collation}));
  const dependencies = complete(await query(
    'SELECT RDB$DEPENDENT_TYPE,RDB$DEPENDENT_NAME,RDB$FIELD_NAME FROM RDB$DEPENDENCIES '+
    'WHERE RDB$DEPENDED_ON_NAME=? AND RDB$DEPENDED_ON_TYPE=1 ORDER BY 1,2,3',[name],5000),
    'A lista de dependências é muito extensa; nenhuma alteração foi aplicada.')
    .map(([kind,object,column]) => ({kind,object:object.trimEnd(),column:column?.trimEnd() || null}));
  const sources = complete(await query(
    'SELECT RDB$DEPENDED_ON_TYPE,RDB$DEPENDED_ON_NAME,RDB$FIELD_NAME FROM RDB$DEPENDENCIES '+
    'WHERE RDB$DEPENDENT_NAME=? AND RDB$DEPENDENT_TYPE=1 ORDER BY 1,2,3',[name],5000),
    'A lista de origens é muito extensa; nenhuma alteração foi aplicada.');
  const triggers = complete(await query(
    'SELECT RDB$TRIGGER_NAME,RDB$TRIGGER_TYPE,RDB$SYSTEM_FLAG,RDB$TRIGGER_INACTIVE,RDB$TRIGGER_SEQUENCE FROM RDB$TRIGGERS '+
    'WHERE RDB$RELATION_NAME=? ORDER BY 1',[name],5000),
    'A lista de triggers é muito extensa; nenhuma alteração foi aplicada.');
  if (!check && triggers.some(t=>t[2] === 3)) issue('O CHECK OPTION desta view não está explícito no SQL armazenado. Edite em uma ferramenta especializada.');
  // Do not return grants, credentials, database path or the connection identity.
  const grants = complete(await query('SELECT RDB$USER,RDB$GRANTOR,RDB$PRIVILEGE,RDB$GRANT_OPTION,RDB$FIELD_NAME,RDB$USER_TYPE '+
    'FROM RDB$USER_PRIVILEGES WHERE RDB$RELATION_NAME=? AND RDB$OBJECT_TYPE IN (0,1) ORDER BY 1,2,3,4,5,6',[name],5000),
    'Há permissões demais para verificar com segurança; nenhuma alteração foi aplicada.');
  const contract=digest(fields.map(f=>[f.name,f.type,f.charset,f.required,f.collation,f.code,f.sub,f.length,f.dimensions]));
  return {select,check,columns,dependencies,contract,base:digest([name,id,format,owner,version,dialect,user,role,databaseId,original,contract,dependencies,sources,triggers,grants])};
}

async function review(operations, request) {
  const {table:name,base,select:proposed} = request;
  const current = await snapshot(operations,name);
  if (current.base!==base) issue('A definição ou as dependências mudaram. Atualize a view e revise novamente.');
  const {select}=scan(proposed,false);
  if (select===current.select) issue('O SELECT não foi alterado.');
  if (select.includes('\uFFFD')) issue('O SELECT contém caracteres que não puderam ser convertidos.');
  // PREPARE only. No user-supplied SELECT is opened or executed during review/commit.
  let before, after;
  try {
    before = await operations.describe(current.select);
    after = await operations.describe(select);
  } catch (error) {
    if (error.workerCode) throw error;
    issue('O Firebird não conseguiu preparar o SELECT. Confira a sintaxe, as colunas e as permissões da conexão.');
  }
  if (before.length!==current.columns.length || before.length!==after.length)
    issue('O SELECT precisa manter a quantidade e a posição das colunas publicadas pela view.');
  const mismatch = before.findIndex((f,i)=>JSON.stringify(f.signature)!==JSON.stringify(after[i].signature));
  if (mismatch>=0) issue('O tipo ou a nulabilidade da posição '+(mismatch+1)+' não corresponde à definição atual. Use um SELECT compatível.');
  const columns = current.columns.map((column,i)=>({...column,expression:after[i].alias}));
  const ddl = 'ALTER VIEW '+sqlIdentifier(name)+' ('+columns.map(c=>sqlIdentifier(c.name)).join(', ')+') AS\n'+select+'\n'+
    (current.check?'WITH CHECK OPTION\n':'');
  const result={before:current.select,after:select,check:current.check,columns,dependencies:current.dependencies,ddl,contract:current.contract};
  return {...result,hash:digest([current.base,result,before,after])};
}

async function viewRead(client,handle,request,charset,operations) {
  const attachment=new AttachmentImpl(client);
  attachment.attachmentHandle=handle;
  const tx=await attachment.startTransaction({accessMode:'READ_ONLY',isolation:'SNAPSHOT',waitMode:'NO_WAIT'});
  try {
    const op=operations(attachment,tx,charset);
    if (request.task==='view-snapshot') return await snapshot(op,request.table);
    return await review(op,request);
  } catch (error) {
    if (error.schemaIssue) return {issue:error.message};
    if (error.workerCode) throw error;
    throw Object.assign(new Error('View metadata failed'),{workerCode:/permission|privilege|not granted/i.test(error.message)?16:18});
  } finally { await tx.rollback(); }
}

async function applyView(operations,request) {
  const fresh=await review(operations,request);
  if (fresh.hash!==request.reviewHash) issue('A revisão da view mudou. Revise novamente.');
  const affected=await operations.execute(fresh.ddl);
  // Verify the server's resulting catalog before authorizing COMMIT, including
  // precision/collation properties not carried in the wire row descriptors.
  const fields=await relationFields(operations.query,request.table);
  const map=f=>[f.name,f.type,f.charset,f.required,f.collation,f.code,f.sub,f.length,f.dimensions];
  if (digest(fields.map(map))!==fresh.contract)
    issue('A definição mudaria a estrutura publicada. A operação foi revertida.');
  return affected;
}

module.exports={viewRead,applyView,scan};

