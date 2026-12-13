'use strict';

const { createHash } = require('node:crypto');
const { AttachmentImpl } = require('node-firebird-driver-native/dist/lib/attachment');
const { verifyObject } = require('./firebird-catalog.cjs');
const { relationFields, fieldType, fieldProperties } = require('./firebird-catalog-objects.cjs');
const { issue, ident, sqlType, parseType, compatible, literal } = require('./firebird-catalog-types.cjs');
const { domainImpact, columnImpact, columnsImpact, assertDomainNotNull } = require('./firebird-catalog-impact.cjs');
const { planAuto } = require('./firebird-catalog-auto.cjs');
const hash = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const clean = s => s == null ? null : s.trimEnd();
const def = s => {
  if (s == null) return null;
  if (Array.from(s).length > 4000 || s.includes('\uFFFD')) issue('Não foi possível obter o valor padrão integral. Confira a definição no banco.');
  return s.trim().replace(/^DEFAULT\s+/i,'');
};
const source = field => 'CAST(SUBSTRING(' + field + ' FROM 1 FOR 4001) AS VARCHAR(4001) CHARACTER SET UTF8)';
function complete(result) {
  if (result.truncated) issue('O catálogo excedeu o limite do editor. A revisão foi interrompida para não omitir referências.');
  return result.rows;
}
async function serverInfo(query) {
  const [[version, dialect, user, role]] = (await query("SELECT RDB$GET_CONTEXT('SYSTEM','ENGINE_VERSION'), MON$SQL_DIALECT, CURRENT_USER, CURRENT_ROLE FROM MON$DATABASE",[],1)).rows;
  const major = Number(version.split('.')[0]);
  if (major === 2) issue('Firebird 2.5 não oferece ALTER COLUMN SET NOT NULL nem identidade nativa. O editor exige Firebird 3 ou superior.');
  if (![3,4,5].includes(major) || dialect !== 3) issue('O editor de estrutura requer Firebird 3, 4 ou 5 com dialeto SQL 3.');
  // A different saved login can use the same connection revision.
  return {version,major,user,role};
}
async function domainInfo(query, name) {
  const [row] = (await query('SELECT f.RDB$FIELD_NAME, '+fieldProperties+', f.RDB$NULL_FLAG,'+source('f.RDB$DEFAULT_SOURCE')+
    ',cs.RDB$CHARACTER_SET_NAME, f.RDB$COLLATION_ID, f.RDB$DIMENSIONS, '+
    'CASE WHEN f.RDB$VALIDATION_BLR IS NULL THEN 0 ELSE 1 END, '+
    'CASE WHEN f.RDB$COMPUTED_BLR IS NULL THEN 0 ELSE 1 END, '+source('f.RDB$VALIDATION_SOURCE')+
    ' FROM RDB$FIELDS f LEFT JOIN RDB$CHARACTER_SETS cs ON f.RDB$CHARACTER_SET_ID=cs.RDB$CHARACTER_SET_ID '+
    "WHERE f.RDB$FIELD_NAME=? AND COALESCE(f.RDB$SYSTEM_FLAG,0)=0 AND f.RDB$FIELD_NAME NOT STARTING WITH 'RDB$'",[name],1)).rows;
  if (!row || clean(row[0]) !== name) issue('O domínio selecionado não está disponível. Atualize a estrutura.');
  if (row[10] || row[12] || row[13]?.length > 4000) issue('Domínios com arrays, cálculos ou validação extensa exigem revisão especializada.');
  return {name,type:fieldType(...row.slice(1,6)),required:Boolean(row[6]),default:def(row[7]),charset:clean(row[8]),
    collation:row[9],check:Boolean(row[11]),validation:row[13]};
}
async function tableSnapshot(query, table, info) {
  await verifyObject(query,{kind:'table',name:table});
  const [[kind, id, format]] = (await query('SELECT RDB$RELATION_TYPE,RDB$RELATION_ID,RDB$FORMAT FROM RDB$RELATIONS WHERE RDB$RELATION_NAME=?',[table],1)).rows;
  if (kind !== 0) issue('Use uma tabela persistente comum para editar colunas.');
  const columns = await relationFields(query,table);
  const flags = complete(await query('SELECT r.RDB$FIELD_NAME,r.RDB$NULL_FLAG,f.RDB$NULL_FLAG,'+source('f.RDB$DEFAULT_SOURCE')+
    ',r.RDB$FIELD_ID,r.RDB$FIELD_POSITION, r.RDB$COLLATION_ID,f.RDB$COLLATION_ID, '+
    'CASE WHEN f.RDB$VALIDATION_BLR IS NULL THEN 0 ELSE 1 END, '+source('r.RDB$DEFAULT_SOURCE')+
    ' FROM RDB$RELATION_FIELDS r JOIN RDB$FIELDS f ON f.RDB$FIELD_NAME=r.RDB$FIELD_SOURCE '+
    'WHERE r.RDB$RELATION_NAME=? ORDER BY r.RDB$FIELD_POSITION',[table],4096));
  const fields = columns.map((f,i) => {
    const r = flags[i];
    if (!r || clean(r[0]) !== f.name || r[5] !== i) issue('O catálogo não retornou posições consistentes para a tabela.');
    return {name:f.name,type:f.type.replaceAll(', ', ',')+(f.dimensions?' [Array]':''),primary:f.primary,computed:f.calculated,identity:f.identity!=null,
      domain:f.domain?.startsWith('RDB$') ? null : f.domain,required:!!(r[1]||r[2]||f.primary),localRequired:!!r[1],domainRequired:!!r[2],
      localDefault:def(r[9]),domainDefault:def(r[3]),charset:f.charset,collation:f.collation,
      customCollation:!!(r[6]||r[7]),check:!!r[8]};
  });
  const names = async sql => complete(await query(sql+' ORDER BY 1',[],16384)).map(([s])=>clean(s));
  const domains = await names("SELECT RDB$FIELD_NAME FROM RDB$FIELDS WHERE COALESCE(RDB$SYSTEM_FLAG,0)=0 AND RDB$FIELD_NAME NOT STARTING WITH 'RDB$'");
  const sequences = await names('SELECT RDB$GENERATOR_NAME FROM RDB$GENERATORS WHERE COALESCE(RDB$SYSTEM_FLAG,0)=0');
  return {version:info.version,major:info.major,table,fields,domains,sequences,hash:hash([table,info,id,format,flags,fields])};
}
async function sharedSnapshot(query, name, info) {
  const domain = await domainInfo(query,name);
  const impact = await domainImpact(query,name);
  return {version:info.version,major:info.major,...domain,impact,hash:hash([info,domain,impact])};
}
function sameSnapshot(current, expected) {
  if (current !== expected) issue('A estrutura ou as dependências mudaram. Atualize a definição e revise novamente.');
}
async function noNulls(query, table, column, major) {
  if ((await query('SELECT FIRST 1 1 FROM '+ident(table,major)+' WHERE '+ident(column,major)+' IS NULL',[],1)).rows.length)
    issue('Há registros com NULL em '+table+'.'+column+'. Corrija os dados antes de tornar o campo obrigatório.');
}
function basePlan(target,info) {
  return {target,version:info.version,statements:[],changes:[],warnings:[],impact:[]};
}
function requireEditable(field) {
  if (field.computed || field.identity || field.charset==='OCTETS') issue('A coluna é calculada, binária ou uma identidade. Esta mudança não é permitida pelo editor.');
  parseType(field.type);
}
function describe(change, title, before, after) {
  change.changes.push({title,before:before??'Sem padrão',after:after??'Sem padrão'});
}
function typedDefault(edit, type, original) {
  if (!edit) return original;
  if (edit.mode==='set') return literal(edit.value,type);
  if (edit.mode!=='drop' || original==null) issue('Não há padrão local para remover. Confira o domínio de origem.');
  return null;
}
async function domainPlan(query, info, draft, expected) {
  const {name,create}=draft, qname=ident(name,info.major);
  if (/^RDB\$/i.test(name)) issue('Use um nome de domínio fora do prefixo reservado RDB$.');
  const plan=basePlan(name,info);
  const prev=create ? null : await sharedSnapshot(query,name,info);
  if (create) {
    if (!draft.type || (await query('SELECT FIRST 1 1 FROM RDB$FIELDS WHERE RDB$FIELD_NAME=?',[name],1)).rows.length)
      issue('Informe o tipo e um nome de domínio ainda não utilizado.');
  } else {
    sameSnapshot(prev.hash,expected);
    plan.impact=prev.impact;
    requireEditable(prev);
  }
  const type=draft.type ? sqlType(draft.type,info.major) : prev.type;
  const next=typedDefault(draft.default,type,prev?.default??null);
  const required=draft.required??prev?.required??false;
  if (required && /^NULL$/i.test(next??'')) issue('Um domínio obrigatório não pode ter NULL como padrão.');
  if (create) {
    plan.statements.push('CREATE DOMAIN '+qname+' AS '+type+(next!=null?' DEFAULT '+next:'')+(required?' NOT NULL':''));
    describe(plan,'Novo domínio', 'Não existe', type + (required?' · obrigatório':' · aceita NULL'));
    if (next!=null) describe(plan,'Padrão do domínio',null,next);
  } else {
    const alter='ALTER DOMAIN '+qname;
    if (prev.type.replaceAll(' ','') !== type.replaceAll(' ','')) {
      compatible(prev.type,type);
      if (prev.collation || prev.check || prev.impact.some(x=>!['Coluna da tabela'].includes(x.type)))
        issue('O domínio possui collation, validações ou dependências além de colunas comuns. Revise esses vínculos antes de alterar o tipo.');
      plan.statements.push(alter+' TYPE '+type+(prev.charset?' CHARACTER SET '+ident(prev.charset,info.major):''));
      describe(plan,'Tipo do domínio',prev.type,type);
    }
    if (prev.default!==next) {
      plan.statements.push(alter+(next==null?' DROP DEFAULT':' SET DEFAULT '+next));
      describe(plan,'Padrão do domínio',prev.default,next);
      plan.warnings.push('Colunas com padrão local continuam usando o valor local. O novo padrão vale para inserções futuras.');
    }
    if (required!==prev.required) {
      if (required) await assertDomainNotNull(query,name,info.major);
      plan.statements.push(alter+(required?' SET NOT NULL':' DROP NOT NULL'));
      describe(plan,'Obrigatoriedade do domínio',prev.required?'NOT NULL':'NULL',required?'NOT NULL':'NULL');
      plan.warnings.push('Restrições locais e chaves continuam em vigor.');
    }
    plan.warnings.push('Alteração compartilhada. Confira todos os objetos afetados, inclusive os que estão em outras páginas.');
  }
  return finish(plan,[info,prev?.hash]);
}
function finish(plan,proof) {
  if (!plan.statements.length) issue('Nenhuma mudança efetiva para revisar.');
  if (plan.statements.length>256) issue('Revise menos alterações por vez. O limite é 256 instruções.');
  plan.warnings=[...new Set(plan.warnings)];
  plan.impact=Array.from(new Map(plan.impact.map(i=>[JSON.stringify(i),i])).values());
  return {...plan,hash:hash([plan,proof])};
}

async function tablePlan(query, info, table, draft, expected) {
  const base = await tableSnapshot(query,table,info);
  sameSnapshot(base.hash,expected);
  const major=info.major, relation=ident(table,major), alter='ALTER TABLE '+relation;
  const plan=basePlan(table,info), proof=[base.hash];
  const names=base.fields.map(f=>f.name), seen=new Set(), extra=[];
  const lookup = name => base.fields.find(f=>f.name===name);
  const phases = [];
  if (draft.changes.filter(change=>change.auto).length>1)
    issue('Revise uma geração automática por vez para conferir nomes e valores de sequência.');
  for (const edit of draft.changes) {
    const prev=edit.original===undefined ? null : lookup(edit.original);
    if (prev===undefined || (prev && seen.has(prev.name))) issue('Coluna ausente ou repetida. Recarregue a tabela.');
    const col=ident(edit.name,major);
    if (prev) seen.add(prev.name);
    if (prev?.name!==edit.name && (lookup(edit.name) || names.includes(edit.name))) issue('Nome já utilizado. Renomeie sem sobrepor outras colunas.');
    const deps=prev ? await columnImpact(query,table,prev.name) : [];
    plan.impact.push(...deps);
    if (prev && (edit.drop || prev.name!==edit.name || edit.type) && (prev.primary || deps.length)) {
      issue('A coluna '+prev.name+' possui chave, índice ou dependências. Consulte Dependências antes de alterar o tipo, renomear ou excluir.');
    }
    if (edit.drop) {
      if (!prev || edit.name!==prev.name || edit.auto || edit.type || edit.default || edit.required!=null)
        issue('A exclusão deve ser a única alteração da coluna.');
      requireEditable(prev);
      names.splice(names.indexOf(prev.name),1);
      plan.statements.push(alter+' DROP '+col);
      describe(plan,'Remover coluna',prev.name+' · '+prev.type,'Coluna excluída');
      plan.warnings.push('A exclusão remove os valores da coluna de todos os registros. Não há recriação automática.');
      continue;
    }
    if (prev) requireEditable(prev);
    const usingDomain=edit.type && 'domain' in edit.type;
    const domain = usingDomain ? await domainInfo(query,edit.type.domain) : null;
    const type=domain?.type ?? (edit.type ? sqlType(edit.type,major) : prev?.type);
    if (!type) issue('Selecione o tipo da nova coluna.');
    if (domain) {
      requireEditable(domain);
      if (domain.check) issue('O domínio contém uma regra CHECK que exige validação prévia dos valores.');
      proof.push(domain);
    }
    if (prev && edit.type) {
      compatible(prev.type,type);
      if (prev.check || prev.customCollation || (domain && (domain.collation || domain.charset!==prev.charset)))
        issue('A troca afetaria uma regra CHECK, charset ou collation. A definição foi preservada.');
    }
    const inherited=edit.type ? domain?.default??null : prev?.domainDefault??null;
    const domainRequired=edit.type ? !!domain?.required : !!prev?.domainRequired;
    const oldDefault=prev?.localDefault??null;
    const local=typedDefault(edit.default,type,oldDefault);
    const effective=local??inherited;
    const localRequired=edit.required??prev?.localRequired??false;
    const required=!!(prev?.primary || localRequired || domainRequired);
    if (edit.required===false && (prev?.primary || domainRequired)) issue('Chave primária ou domínio obrigatório impede aceitar NULL.');
    if (required && /^NULL$/i.test(effective??'')) issue('O padrão efetivo NULL é incompatível com NOT NULL.');
    const typeSql=domain ? ident(domain.name,major) : type + (prev?.charset ? ' CHARACTER SET '+ident(prev.charset,major) : '');
    let identity='';
    if (edit.auto) {
      if (prev && (prev.name!==edit.name || edit.type || edit.default)) issue('Revise a geração automática separadamente da troca de nome, tipo ou padrão.');
      if (edit.auto.mode==='identity' && (edit.default || edit.required===false)) issue('A identidade nativa é obrigatória e não admite padrão separado.');
      const auto=await planAuto({query, table, field:{...prev, name:edit.name,type,required,
        domain:domain?.name??prev?.domain,localDefault:local,domainDefault:inherited},auto:edit.auto,major,isNew:!prev});
      if (auto.identityClause) identity=' '+auto.identityClause;
      extra.push(...auto.statements);
      proof.push(auto.proof);
      describe(plan,'Autoincremento de '+edit.name,'Sem gerador configurado',auto.summary);
      plan.warnings.push(...auto.warnings);
    }
    if (!prev) {
      if (required && effective===null && !identity && (await query('SELECT FIRST 1 1 FROM '+relation,[],1)).rows.length)
        issue('A tabela possui registros. Adicione um padrão válido ou crie a coluna aceitando NULL.');
      names.push(edit.name);
      plan.statements.push(alter+' ADD '+col+' '+typeSql+identity+(local!==null?' DEFAULT '+local:'')+
        (localRequired && !identity && !domainRequired?' NOT NULL':''));
      describe(plan,'Nova coluna '+edit.name,'Não existe',typeSql+(required||identity?' · NOT NULL':' · aceita NULL'));
    } else {
      const previous=ident(prev.name,major), change=alter+' ALTER COLUMN '+previous;
      if (required && !prev.required) await noNulls(query,table,prev.name,major);
      if (edit.type) {
        plan.statements.push(change+' TYPE '+typeSql);
        describe(plan,'Tipo de '+prev.name,(prev.domain?prev.domain+' · ':'')+prev.type,(domain?domain.name+' · ':'')+type);
      }
      if (edit.default && local!==oldDefault) plan.statements.push(change+(local===null?' DROP DEFAULT':' SET DEFAULT '+local));
      if (edit.required!==undefined && localRequired!==prev.localRequired && !(domainRequired && localRequired)) {
        plan.statements.push(change+(localRequired?' SET NOT NULL':' DROP NOT NULL'));
      }
      if (required!==prev.required) describe(plan,'Obrigatoriedade de '+prev.name,prev.required?'NOT NULL':'NULL',required?'NOT NULL':'NULL');
      if (edit.name!==prev.name) {
        names[names.indexOf(prev.name)]=edit.name;
        phases.push(change+' TO '+col);
        describe(plan,'Nome da coluna',prev.name,edit.name);
      }
    }
    if (edit.default || edit.type && (effective!=null || prev?.domainDefault!=null)) {
      const label=(v,base)=>v??(base!=null?base+' (herdado)':'Sem padrão');
      describe(plan,'Padrão efetivo de '+edit.name, label(oldDefault,prev?.domainDefault),label(local,inherited));
      plan.warnings.push(prev?'Alterar o padrão não preenche os registros existentes.':'O Firebird pode aplicar o padrão da nova coluna às linhas existentes.');
    }
  }
  if (!names.length) issue('A tabela precisa de ao menos uma coluna.');
  plan.statements.push(...phases);
  if (draft.order) {
    if (draft.order.length!==names.length || new Set(draft.order).size!==names.length || draft.order.some(name=>!names.includes(name)))
      issue('A ordem precisa conter exatamente as colunas finais, sem duplicatas.');
    const initial=names.slice();
    for (const [i,name] of draft.order.entries()) {
      const at=names.indexOf(name);
      if (at===i) continue;
      plan.statements.push(alter+' ALTER COLUMN '+ident(name,major)+' POSITION '+(i+1));
      names.splice(i,0,...names.splice(at,1));
      plan.warnings.push('A nova ordem afeta integrações que leem os campos pela posição.');
    }
    const moved = [];
    names.forEach((name,i)=>{
      if (initial[i]===name) return;
      describe(plan,'Posição de '+name,String(initial.indexOf(name)+1),String(i+1));
      // Renamed columns already contributed their dependencies using the original name.
      if (!seen.has(name) && lookup(name)) moved.push(name);
    });
    if (moved.length) plan.impact.push(...await columnsImpact(query,table,moved));
  }
  plan.statements.push(...extra);
  return finish(plan,proof);
}
async function compose(query, request, info) {
  const {table,draft,base}=request;
  return draft.kind==='table' ? tablePlan(query,info,table,draft,base) : domainPlan(query,info,draft,base);
}
async function schemaRead(client,handle,request,charset,operations) {
  const attachment = new AttachmentImpl(client);
  attachment.attachmentHandle = handle;
  const tx = await attachment.startTransaction({accessMode:'READ_ONLY',isolation:'SNAPSHOT',waitMode:'NO_WAIT'});
  try {
    const {query}=operations(attachment,tx,charset), info=await serverInfo(query);
    let result;
    switch(request.task) {
      case 'snapshot': result=await tableSnapshot(query,request.table,info); break;
      case 'domain': result=await sharedSnapshot(query,request.name,info); break;
      case 'impact':
        await verifyObject(query,{kind:'table',name:request.table});
        result=await columnImpact(query,request.table,request.name); break;
      case 'review':
        result=await compose(query,request,info);
        if (result.statements.some(s=>/[^\x00-\x7f]/.test(s)) && !/^UTF8$/i.test(charset))
          issue('Para alterar nomes ou valores não ASCII, use uma conexão UTF8.');
        break;
      default: issue('Pedido de revisão desconhecido.');
    }
    if (Buffer.byteLength(JSON.stringify(result)) > 2*1024*1024) issue('A definição e os vínculos excedem 2 MiB. A revisão foi bloqueada sem omitir referências.');
    return result;
  } catch(error) {
    if (error.schemaIssue) return {issue:error.message};
    if (error.workerCode) throw error;
    throw Object.assign(new Error('Schema inspection failed'),{workerCode:/permission|privilege|not granted/i.test(error.message)?16:18});
  } finally { await tx.rollback(); }
}
async function applySchema({query,execute},request) {
  const fresh=await compose(query,request,await serverInfo(query));
  sameSnapshot(fresh.hash,request.reviewHash);
  for (const sql of fresh.statements) await execute(sql);
  return fresh.statements.length;
}
module.exports={schemaRead,applySchema,tablePlan,domainPlan};
