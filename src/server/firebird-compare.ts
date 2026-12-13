import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { firebirdCategories, type FirebirdCatalog, type FirebirdObjectDetail } from '@/lib/firebird-catalog';
import type { CatalogKind, CompareSource, ComparisonItem, ComparisonReference, FirebirdComparison } from '@/lib/firebird-compare';
import { readCatalog, readObject } from './firebird-catalog';
import { authorizedRecord, checkFirebirdResultAccess } from './firebird-connections';
import { getContext } from './auth';
import { currentSession } from './mfa';
import { transaction } from './storage';

const readers = { readCatalog, readObject, checkFirebirdResultAccess };
const source = z.object({
  id: z.uuid(),
  revision: z.number().int().positive(),
  // withFirebirdAccess validates the credentials using the connection's usual rules.
  temporary: z.object({ username:z.string(), password:z.string() }).strict().optional(),
}).strict();
const sources = z.tuple([source, source]);
const reference = source.pick({ id: true, revision: true }).strict();
const references = z.tuple([reference, reference]);

// Check both grants against the same local snapshot, without attaching to Firebird.
export async function checkFirebirdComparisonAccess(headers: Headers, first: ComparisonReference,
  second: ComparisonReference, expectedOwnerId: string): Promise<null> {
  const session = await currentSession(headers);
  if (expectedOwnerId !== session.userId) throw new AppError('FORBIDDEN', 'A conta ativa mudou. Abra as conexões novamente.');
  const pair = references.safeParse([first, second]);
  if (!pair.success || pair.data[0].id === pair.data[1].id) {
    throw new AppError('VALIDATION', 'Selecione dois registros de conexão diferentes e atualizados.');
  }
  const { db } = await getContext();
  return transaction(db, () => {
    for (const { id, revision } of pair.data) authorizedRecord(db, session, id, revision);
    return null;
  });
}

const kinds = Object.keys(firebirdCategories) as CatalogKind[];
const columnLimit = 4096; // relationFields rejects a truncated result above this limit.
type Side = { entries: Map<string, string | undefined>; complete: boolean };

function validName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 63 && value.trim().length > 0 &&
    value.isWellFormed() && !value.includes('\0');
}

function invalidMetadata(): never {
  throw new AppError('VALIDATION', 'Não foi possível conferir a estrutura atual. Atualize os catálogos e tente novamente.');
}

function names(catalog: FirebirdCatalog, kind: CatalogKind): Side {
  const group = catalog.groups.find(item => item.kind === kind);
  const entries = new Map<string, undefined>();
  if (!group) return { entries, complete:false };
  for (const name of group.names) {
    if (!validName(name) || entries.has(name)) invalidMetadata();
    entries.set(name, undefined);
  }
  if (!Number.isSafeInteger(group.count) || group.count < entries.size) invalidMetadata();
  return { entries, complete:group.count === entries.size };
}

function columns(detail: FirebirdObjectDetail, table: string): Side {
  const grid = detail.sections.find(section => section.key === 'columns')?.grid;
  if (detail.kind !== 'table' || detail.name !== table || !grid || !grid.rows.length || grid.rows.length > columnLimit) {
    invalidMetadata();
  }
  const nameIndex = grid.columns.indexOf('Nome');
  const typeIndex = grid.columns.indexOf('Tipo');
  const entries = new Map<string, string>();
  for (const row of grid.rows) {
    const name = row[nameIndex], type = row[typeIndex];
    if (!validName(name) || entries.has(name) || typeof type !== 'string' || !type.trim()) invalidMetadata();
    entries.set(name, type);
  }
  if (!grid.truncated && detail.tableFields && (entries.size !== detail.tableFields.length ||
    detail.tableFields.some(field => !entries.has(field.name)))) invalidMetadata();
  return { entries, complete:grid.truncated === false };
}

function compare(kind: ComparisonItem['kind'], first: Side, second: Side): ComparisonItem[] {
  const items: ComparisonItem[] = [];
  const names = new Set([...first.entries.keys(), ...second.entries.keys()]);
  for (const name of Array.from(names).sort()) {
    const inFirst = first.entries.has(name), inSecond = second.entries.has(name);
    // A paged catalog can prove presence but cannot prove absence.
    if ((!inFirst && !first.complete) || (!inSecond && !second.complete)) continue;
    const item: ComparisonItem = { kind, name, presence:inFirst && inSecond ? 'both' : inFirst ? 'first' : 'second' };
    if (kind === 'column') {
      if (inFirst) item.typeFirst = first.entries.get(name);
      if (inSecond) item.typeSecond = second.entries.get(name);
    }
    items.push(item);
  }
  return items;
}

export async function compareFirebirdStructure(headers: Headers, first: CompareSource, second: CompareSource,
  table?: string, io = readers): Promise<FirebirdComparison> {
  const parsed = sources.safeParse([first, second]);
  if (!parsed.success || parsed.data[0].id === parsed.data[1].id) {
    throw new AppError('VALIDATION', 'Selecione dois registros de conexão diferentes e atualizados.');
  }
  if (table !== undefined && !validName(table)) throw new AppError('VALIDATION', 'Selecione uma tabela em comum.');

  const pair = parsed.data;
  const checkBoth = () => Promise.all(pair.map(({ id, revision }) => io.checkFirebirdResultAccess(headers, id, revision)));
  await checkBoth();
  const [a, b] = await Promise.all(pair.map(({ id, revision, temporary }) => io.readCatalog(headers, id, revision, temporary)));
  const items: ComparisonItem[] = [];
  const incomplete = new Set<CatalogKind>();
  for (const kind of kinds) {
    const left = names(a, kind), right = names(b, kind);
    if (!left.complete || !right.complete) incomplete.add(kind);
    items.push(...compare(kind, left, right));
  }

  let fields: ComparisonItem[] = [];
  if (table !== undefined) {
    if (!items.some(item => item.kind === 'table' && item.name === table && item.presence === 'both')) {
      throw new AppError('VALIDATION', 'A tabela precisa constar nos dois catálogos atuais. Atualize a comparação.');
    }
    const [left, right] = await Promise.all(pair.map(async ({ id, revision, temporary }) =>
      columns(await io.readObject(headers, id, revision, { kind:'table', name:table }, temporary), table)));
    if (!left.complete || !right.complete) incomplete.add('table');
    fields = compare('column', left, right);
  }

  // The first connection may have been revoked while waiting for the second.
  await checkBoth();
  return { items, columns:fields, ...(table === undefined ? {} : { table }),
    partial:incomplete.size > 0, incompleteKinds:[...incomplete] };
}
