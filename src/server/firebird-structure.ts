import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { schemaTypes, type SchemaDraft, type SchemaReview } from '@/lib/firebird-schema';
import { withFirebirdAccess } from './firebird-connections';
import { authorizeSchemaAccess, inspectSchema, schemaObjectName, type SchemaContext } from './firebird-schema-access';
import { runFirebirdWorker } from './firebird-probe';

const nativeColumnType = z.strictObject({type:z.enum(schemaTypes),length:z.number().int().min(1).max(8191).optional(),
  precision:z.number().int().min(1).max(38).optional(),scale:z.number().int().min(0).max(38).optional()});
const defaultEdit = z.union([z.strictObject({mode:z.literal('drop')}), z.strictObject({mode:z.literal('set'),
  value:z.string().max(2048).refine(v=>v.isWellFormed() && !/[\x00-\x1f]/.test(v))})]);
const autoIncrement = z.strictObject({mode:z.enum(['sequence','identity']),sequence:schemaObjectName.optional(),trigger:schemaObjectName.optional(),
  reuse:z.boolean().optional(),next:z.string().regex(/^[1-9]\d{0,18}$/).optional()});
const columnChange = z.strictObject({name:schemaObjectName,original:schemaObjectName.optional(),drop:z.boolean().optional(),
  type:z.union([nativeColumnType,z.strictObject({domain:schemaObjectName})]).optional(),required:z.boolean().optional(),default:defaultEdit.optional(),auto:autoIncrement.optional()});
const schemaChange = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('table'),changes:z.array(columnChange).max(128),order:z.array(schemaObjectName).min(1).max(4096).optional()}),
  z.strictObject({kind:z.literal('domain'),name:schemaObjectName,create:z.boolean(),type:nativeColumnType.optional(),required:z.boolean().optional(),default:defaultEdit.optional()}),
]);
const revisionHash = z.string().regex(/^[a-f0-9]{64}$/);
const key = randomBytes(32); // Reviews are short-lived and invalid after the single replica restarts.
const invalid = (message:string) => new AppError('VALIDATION',message);
export function validateDraft(table: string, draft: SchemaDraft, base: string): SchemaDraft {
  const parsed = schemaChange.safeParse(draft);
  const message = 'Confira o destino, os tipos, os nomes e a versão da estrutura.';
  if (!parsed.success || !schemaObjectName.safeParse(table).success) throw invalid(message);

  const change = parsed.data;
  if (change.kind === 'domain' && change.name !== table) throw invalid(message);
  const createsDomain = change.kind === 'domain' && change.create;
  const validBase = createsDomain ? base === '' : revisionHash.safeParse(base).success;
  if (!validBase) throw invalid(message);
  return change;
}

export type { SchemaContext } from './firebird-schema-access';

export async function readSchema<T extends object>(headers:Headers,ctx:SchemaContext, task:'snapshot'|'domain'|'impact',table:string, field?:string) {
  await authorizeSchemaAccess(headers, ctx);
  if (!schemaObjectName.safeParse(table).success || (task==='impact' && !schemaObjectName.safeParse(field).success))
    throw invalid('Selecione um objeto do catálogo.');
  return inspectSchema<T>(headers,ctx,{task,table,name:field??table});
}

function proof(session:string,ctx:SchemaContext,table:string,base:string,draft:SchemaDraft,hash:string,until:number) {
  return createHmac('sha256',key).update(JSON.stringify([session,ctx.ownerId,ctx.id,ctx.revision,ctx.temporary?.username,
    table,base,draft,hash,until])).digest('hex');
}
export async function reviewSchema(headers:Headers,ctx:SchemaContext,table:string,base:string,change:SchemaDraft) {
  const session=await authorizeSchemaAccess(headers, ctx);
  const draft=validateDraft(table,change,base);
  const result=await inspectSchema<SchemaReview>(headers,ctx,{task:'review',table,draft,base});
  const until=Date.now()+10*60_000;
  const token=[until,result.hash,proof(session,ctx,table,base,draft,result.hash,until)].join('.');
  return {...result,hash:token};
}
export async function commitSchema(headers:Headers,ctx:SchemaContext,table:string,base:string,change:SchemaDraft,token:string,confirmation:string) {
  const session=await authorizeSchemaAccess(headers, ctx);
  const draft=validateDraft(table,change,base);
  if (confirmation!==table) throw invalid('Digite o nome exato do destino para aplicar.');
  const [expiry,reviewHash,mac]=typeof token==='string' && /^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token) ? token.split('.') : [];
  if (!expiry || Number(expiry)<Date.now() ||
      !timingSafeEqual(Buffer.from(mac), Buffer.from(proof(session,ctx,table,base,draft,reviewHash,Number(expiry)))))
    throw invalid('A revisão expirou ou foi alterada. Revise a proposta novamente.');
  return withFirebirdAccess(headers,ctx.id,ctx.revision,ctx.temporary,(options,allow)=>
    runFirebirdWorker<{affected:number}>(options,{mode:'mutation',schema:true,table,draft,base,reviewHash},allow));
}
