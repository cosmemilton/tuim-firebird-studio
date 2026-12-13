import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { ProcedureDraft, ProcedureOperation, ProcedureReview, ProcedureSnapshot } from '@/lib/firebird-procedure';
import { withFirebirdAccess } from './firebird-connections';
import { authorizeSchemaAccess, inspectSchema, schemaObjectName as objectName, type SchemaContext } from './firebird-schema-access';
import { runFirebirdWorker } from './firebird-probe';

const key = randomBytes(32);
const invalid = (message: string) => new AppError('VALIDATION', message);
const source = (max: number) => z.string().max(max).refine(s =>
  s.isWellFormed() && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufffd]/.test(s));
const parameter = z.strictObject({
  name: objectName, type: source(512), notNull: z.boolean(), defaultValue: source(8192).nullable(),
});
const shape = z.strictObject({
  inputs: z.array(parameter).max(255), outputs: z.array(parameter).max(255),
  declarations: source(64000), body: source(64000),
});

// Neither reviewed SQL nor statements are accepted back from the browser.
export function parseProcedureDraft(name: string, base: string, value: unknown): ProcedureDraft {
  const result = shape.safeParse(value);
  if (typeof base !== 'string' || !/^[a-f0-9]{64}$/.test(base) || !objectName.safeParse(name).success ||
      !result.success || !result.data.body.trim() || result.data.outputs.some(p => p.defaultValue !== null))
    throw invalid('Confira o nome, os parâmetros, as declarações locais e o corpo da procedure.');
  if (Buffer.byteLength(JSON.stringify(result.data)) > 160000)
    throw invalid('A definição ultrapassa o limite de tamanho do editor.');
  return result.data;
}

async function authorize(headers: Headers, ctx: SchemaContext, operation: ProcedureOperation, name: string) {
  if (!['create','alter'].includes(operation) || !(operation === 'create' && name === '' || objectName.safeParse(name).success))
    throw invalid('Escolha a operação e informe o nome da procedure.');
  return authorizeSchemaAccess(headers, ctx);
}


function proof(session: string, ctx: SchemaContext, operation: ProcedureOperation, name: string,
  base: string, draft: ProcedureDraft, hash: string, expires: number) {
  return createHmac('sha256', key).update(JSON.stringify([
    session, ctx.ownerId, ctx.id, ctx.revision, ctx.temporary?.username, operation, name, base, draft, hash, expires,
  ])).digest('hex');
}

export async function loadProcedure(headers: Headers, ctx: SchemaContext, operation: ProcedureOperation, name: string) {
  await authorize(headers, ctx, operation, name);
  return inspectSchema<ProcedureSnapshot>(headers, ctx, {task:'procedure-snapshot', operation, table:name});
}

export async function reviewProcedure(headers: Headers, ctx: SchemaContext, operation: ProcedureOperation, name: string,
  base: string, value: ProcedureDraft) {
  const session = await authorize(headers, ctx, operation, name);
  const draft = parseProcedureDraft(name, base, value);
  const review = await inspectSchema<ProcedureReview>(headers, ctx, {task:'procedure-review', operation, table:name, base, draft});
  const expires = Date.now() + 10 * 60_000;
  const mac = proof(session, ctx, operation, name, base, draft, review.hash, expires);
  return {...review, hash:[expires, review.hash, mac].join('.')};
}

export async function applyProcedure(headers: Headers, ctx: SchemaContext, operation: ProcedureOperation, name: string,
  base: string, value: ProcedureDraft, token: string, confirmation: string, confirmedDestination: string) {
  const session = await authorize(headers, ctx, operation, name);
  const draft = parseProcedureDraft(name, base, value);
  if (confirmation !== name || confirmedDestination !== ctx.id)
    throw invalid('Confirme o banco de destino e digite o nome exato da procedure.');
  const match = typeof token === 'string' && /^(\d{13})\.([a-f0-9]{64})\.([a-f0-9]{64})$/.exec(token);
  if (!match || Number(match[1]) <= Date.now() || !timingSafeEqual(Buffer.from(match[3]),
      Buffer.from(proof(session, ctx, operation, name, base, draft, match[2], Number(match[1])))))
    throw invalid('A revisão expirou ou foi alterada. Revise a procedure novamente.');
  return withFirebirdAccess(headers, ctx.id, ctx.revision, ctx.temporary, (options, allow) =>
    runFirebirdWorker<{affected:number}>(options, {
      mode:'mutation', procedureDefinition:true, operation, table:name, base, draft, reviewHash:match[2],
    }, () => {
      if (Number(match[1]) <= Date.now()) throw invalid('A revisão expirou. Revise a procedure novamente.');
      allow();
    }));
}
