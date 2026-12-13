import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { ViewReview, ViewSnapshot } from '@/lib/firebird-view';
import { withFirebirdAccess } from './firebird-connections';
import { authorizeSchemaAccess, inspectSchema, schemaObjectName as objectName, type SchemaContext } from './firebird-schema-access';
import { runFirebirdWorker } from './firebird-probe';

const key=randomBytes(32);
const baseHash=z.string().regex(/^[a-f0-9]{64}$/);
const source=z.string().min(1).max(32000).refine(s=>s.isWellFormed() && Buffer.byteLength(s)<=32000 && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(s));
const invalid=(message:string)=>new AppError('VALIDATION',message);

async function authorize(headers:Headers,ctx:SchemaContext,name:string) {
  if (!objectName.safeParse(name).success) throw invalid('Selecione uma view do catálogo.');
  return authorizeSchemaAccess(headers, ctx);
}
function validate(base:string,select:string) {
  if (!baseHash.safeParse(base).success || !source.safeParse(select).success)
    throw invalid('Confira a definição e a versão da view antes de revisar.');
}
function proof(session:string,ctx:SchemaContext,name:string,base:string,select:string,reviewHash:string,expiry:number) {
  return createHmac('sha256',key).update(JSON.stringify([session,ctx.ownerId,ctx.id,ctx.revision,ctx.temporary?.username,
    name,base,select,reviewHash,expiry])).digest('hex');
}
export async function loadViewDefinition(headers:Headers,ctx:SchemaContext,name:string) {
  await authorize(headers,ctx,name);
  return inspectSchema<ViewSnapshot>(headers,ctx,{task:'view-snapshot',table:name});
}
export async function reviewViewDefinition(headers:Headers,ctx:SchemaContext,name:string,base:string,select:string) {
  const session=await authorize(headers,ctx,name);
  validate(base,select);
  const review=await inspectSchema<ViewReview>(headers,ctx,{task:'view-review',table:name,base,select});
  const expiry=Date.now()+10*60_000;
  return {...review,hash:[expiry,review.hash,proof(session,ctx,name,base,select,review.hash,expiry)].join('.')};
}
export async function applyViewDefinition(headers:Headers,ctx:SchemaContext,name:string,base:string,select:string,token:string,confirmation:string) {
  const session=await authorize(headers,ctx,name);
  validate(base,select);
  if (confirmation!==name) throw invalid('Digite o nome exato da view para confirmar.');
  const [expiry,reviewHash,mac]=typeof token==='string' && /^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(token) ? token.split('.') : [];
  if (!expiry || Number(expiry)<Date.now() ||
      !timingSafeEqual(Buffer.from(mac),Buffer.from(proof(session,ctx,name,base,select,reviewHash,Number(expiry)))))
    throw invalid('A revisão expirou ou foi alterada. Revise a definição novamente.');
  return withFirebirdAccess(headers,ctx.id,ctx.revision,ctx.temporary,(options,allow)=>
    runFirebirdWorker<{affected:number}>(options,{mode:'mutation',viewDefinition:true,table:name,base,select,reviewHash},allow));
}

