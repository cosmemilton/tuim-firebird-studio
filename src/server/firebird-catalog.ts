import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { firebirdCategories, type FirebirdCatalog, type FirebirdExportTarget, type FirebirdGrid, type FirebirdMetadata, type FirebirdMetadataSearch, type FirebirdMonitor, type FirebirdNamePage, type FirebirdObjectDetail, type FirebirdObjectKind, type FirebirdObjectRef, type FirebirdRowOptions } from '@/lib/firebird-catalog';
import type { FirebirdLogin } from '@/lib/firebird-connections';
import type { FirebirdDiagnostics } from '@/lib/firebird-catalog';
import { checkFirebirdResultAccess, withFirebirdAccess } from './firebird-connections';
import { runFirebirdWorker } from './firebird-probe';

const identifier = z.string().min(1).max(63).regex(/^[^\x00]*$/);
const objectSchema = z.object({
  kind: z.enum(Object.keys(firebirdCategories) as [FirebirdObjectRef['kind'], ...FirebirdObjectRef['kind'][]]), name: identifier,
}).strict();
const metadataBatch = z.array(objectSchema).min(1).max(20);
const rowOptions = z.object({
  first: z.number().int().min(1).max(50).optional(), columns: z.array(identifier).min(1).max(128).optional(),
  where: z.object({ column: identifier, value: z.union([z.string().max(2048), z.number().finite(), z.null()]) }).strict().optional(),
  matches: z.array(z.object({ column: identifier, value: z.string().max(1024) }).strict()).min(1).max(16).optional(),
  order: z.object({ column: identifier, descending: z.boolean() }).strict().optional(),
}).strict();

export function readCatalog(headers: Headers, id: string, revision: number, temporary?: FirebirdLogin) {
  return withFirebirdAccess(headers, id, revision, temporary, options => runFirebirdWorker<FirebirdCatalog>(options, { mode: 'catalog' }));
}

export function readFirebirdMonitor(headers: Headers, id: string, revision: number, temporary?: FirebirdLogin) {
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdMonitor>(options, { mode: 'monitor' }));
}

export function normalizeSearchTerm(term: unknown): string {
  const value = typeof term === 'string' ? term.trim() : '';
  if (!value || value.includes('\0') || !value.isWellFormed() || Array.from(value).length > 63) {
    throw new AppError('VALIDATION', 'Informe um nome ou trecho de 1 a 63 caracteres para pesquisar no catálogo.');
  }
  return value;
}

export function searchMetadata(headers: Headers, id: string, revision: number, term: string, temporary?: FirebirdLogin) {
  const normalized = normalizeSearchTerm(term);
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdMetadataSearch>(options, { mode: 'search', term: normalized }));
}

export function readNames(headers: Headers, id: string, revision: number, kind: FirebirdObjectKind, after: string, temporary?: FirebirdLogin) {
  if (!Object.hasOwn(firebirdCategories, kind) || !identifier.safeParse(after).success) throw new AppError('VALIDATION', 'Selecione uma categoria válida.');
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdNamePage>(options, { mode: 'names', kind, after }));
}

export function readObject(headers: Headers, id: string, revision: number, object: FirebirdObjectRef, temporary?: FirebirdLogin) {
  const parsed = objectSchema.safeParse(object);
  if (!parsed.success) throw new AppError('VALIDATION', 'Selecione um objeto válido do catálogo.');
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdObjectDetail>(options, { mode: 'object', object: parsed.data }));
}

export async function readExportTarget(headers: Headers, id: string, revision: number, expectedOwnerId: string,
  name: string, temporary?: FirebirdLogin) {
  const target = identifier.safeParse(name);
  if (!target.success || !target.data.isWellFormed() || typeof expectedOwnerId !== 'string' || !expectedOwnerId) {
    throw new AppError('VALIDATION', 'Selecione uma tabela de destino desta conexão.');
  }
  await checkFirebirdResultAccess(headers, id, revision, expectedOwnerId);
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdExportTarget>(options, { mode: 'export-target', name: target.data }));
}

export function readMetadata(headers: Headers, id: string, revision: number, objects: FirebirdObjectRef[], temporary?: FirebirdLogin) {
  const parsed = metadataBatch.safeParse(objects);
  if (!parsed.success) throw new AppError('VALIDATION', 'Selecione entre 1 e 20 objetos válidos por lote de metadados.');
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdMetadata[]>(options, { mode: 'metadata', objects: parsed.data }));
}

function rowRequest(object: FirebirdObjectRef, selection?: FirebirdRowOptions) {
  const parsed = objectSchema.safeParse(object);
  const fields = rowOptions.safeParse(selection ?? {});
  if (!parsed.success || !['table', 'view'].includes(parsed.data.kind) || !fields.success) {
    throw new AppError('VALIDATION', 'Selecione uma tabela ou view, colunas disponíveis e um limite entre 1 e 50.');
  }
  return { mode: 'rows', object: parsed.data, selection: fields.data };
}

export async function readRows(headers: Headers, id: string, revision: number, object: FirebirdObjectRef,
  temporary?: FirebirdLogin, selection?: FirebirdRowOptions, editorOwnerId?: string) {
  const request = rowRequest(object, selection);
  if (editorOwnerId !== undefined) await checkFirebirdResultAccess(headers, id, revision, editorOwnerId);
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdGrid>(options, editorOwnerId === undefined ? request : { ...request, diagnostics:'execute' }));
}

export async function prepareFirebirdPlan(headers: Headers, id: string, revision: number, ownerId: string,
  object: FirebirdObjectRef, selection: FirebirdRowOptions, temporary?: FirebirdLogin) {
  const request = rowRequest(object, selection);
  if (typeof ownerId !== 'string' || !ownerId) throw new AppError('FORBIDDEN', 'Abra a conexão novamente.');
  await checkFirebirdResultAccess(headers, id, revision, ownerId);
  return withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<FirebirdDiagnostics>(options, { ...request, diagnostics:'prepare' }));
}
