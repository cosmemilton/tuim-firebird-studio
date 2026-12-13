import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { parseReadSelect } from '@/lib/read-select';
import type { SavedQuery } from '@/lib/saved-queries';
import { getContext } from './auth';
import { authorizedRecord } from './firebird-connections';
import { currentSession } from './mfa';
import { decryptSetting, encryptSetting, settingsKey } from './settings-crypto';
import { transaction } from './storage';

type Scope = { db: DatabaseSync; connectionId: string; userId: string; key: () => Buffer };

async function withQueries<T>(headers: Headers, connectionId: string, revision: number, run: (scope: Scope) => T, expectedOwnerId?: string) {
  const session = await currentSession(headers);
  if (expectedOwnerId !== undefined && expectedOwnerId !== session.userId) {
    throw new AppError('FORBIDDEN', 'A conta ativa mudou. Abra a conexão novamente.');
  }
  const { db, auth } = await getContext();
  const { secret } = await auth.$context;
  return transaction(db, () => {
    // Recheck membership, MFA, sharing and revision in the same local transaction.
    authorizedRecord(db, session, connectionId, revision);
    return run({ db, connectionId, userId:session.userId, key:() => settingsKey(secret, 'saved-query') });
  });
}

function binding({ connectionId, userId }: Scope, queryId: string) {
  return JSON.stringify(['saved-query', connectionId, userId, queryId]);
}

function unavailable(): never {
  throw new AppError('VALIDATION', 'Consulta salva indisponível. Atualize a lista e tente novamente.');
}

function rejectCredentials(): never {
  throw new AppError('VALIDATION', 'Remova senhas, tokens e chaves de acesso antes de salvar a consulta.');
}

// Guard against recognizable credentials in names or literals. Never log the input.
function checkContent(text: string) {
  if (/(?:senha|password|passwd|pwd|secret|segredo|token|api[ _-]?key|chave[ _-]?api|authorization)["']?\s*[:=]\s*\S/i.test(text) ||
      /\b(?:bearer|basic)\s+[A-Za-z0-9+/_=-]{8,}|-----BEGIN [\w ]*PRIVATE KEY-----|:\/\/[^\s:/@]+:[^\s/@]+@/i.test(text) ||
      /\b(?:eyJ[\w-]+\.[\w-]+\.[\w-]+|gh[pousr]_[\w-]{20,}|sk-[\w-]{20,})\b/.test(text)) rejectCredentials();
}

function validateSql(sql: string) {
  if (typeof sql !== 'string' || sql.length > 4096 || !sql.isWellFormed() || sql.includes('\0')) {
    throw new AppError('VALIDATION', 'Informe uma consulta SELECT com até 4096 caracteres.');
  }
  let parsed: ReturnType<typeof parseReadSelect>;
  try { parsed = parseReadSelect(sql); }
  catch { throw new AppError('VALIDATION', 'Confira a sintaxe e salve apenas um SELECT compatível com o editor.'); }
  const { columns = [], where, order } = parsed.options;
  const ids = [parsed.name, ...columns, where?.column, order?.column];
  if (columns.length > 128 || ids.some(id => id !== undefined && (id.length > 63 || !id.trim())) ||
      (typeof where?.value === 'string' && where.value.length > 2048)) {
    throw new AppError('VALIDATION', 'Confira os limites de colunas, identificadores e valores do editor SQL.');
  }
  if (where && where.value !== null) {
    const field = where.column.normalize('NFKD').replace(/[^a-z0-9]/gi, '');
    if (/senha|password|passwd|pwd|secret|segredo|token|apikey|chaveapi|accesskey|privatekey|authorization/i.test(field)) {
      rejectCredentials();
    }
    checkContent(String(where.value));
  }
  checkContent(sql);
}

function availableName({ db, connectionId, userId }: Scope, raw: string, id: string) {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name || !name.isWellFormed() || name.length > 80 || /[\x00-\x1f\x7f]/.test(raw)) {
    throw new AppError('VALIDATION', 'Informe um nome de 1 a 80 caracteres em uma única linha.');
  }
  checkContent(name);
  const nameKey = name.normalize('NFC').toLocaleLowerCase('pt-BR');
  if (db.prepare(`SELECT 1 FROM console_saved_query
      WHERE connection_id=? AND user_id=? AND name_key=? AND id<>?`).get(connectionId, userId, nameKey, id)) {
    throw new AppError('VALIDATION', 'Já existe uma consulta com esse nome nesta conexão.');
  }
  return { name, nameKey };
}

export function listSavedQueries(headers: Headers, connectionId: string, revision: number): Promise<SavedQuery[]> {
  return withQueries(headers, connectionId, revision, ({ db, userId }) =>
    db.prepare('SELECT id,name FROM console_saved_query WHERE connection_id=? AND user_id=? ORDER BY name_key')
      .all(connectionId, userId).map(row => ({ id:String(row.id), name:String(row.name) })));
}

export function openSavedQuery(headers: Headers, connectionId: string, revision: number, queryId: string): Promise<SavedQuery & { sql: string }> {
  return withQueries(headers, connectionId, revision, scope => {
    if (!z.uuid().safeParse(queryId).success) unavailable();
    const row = scope.db.prepare('SELECT name,sql_ciphertext FROM console_saved_query WHERE connection_id=? AND user_id=? AND id=?')
      .get(connectionId, scope.userId, queryId);
    if (!row) unavailable();
    let sql: string;
    try { sql = decryptSetting(String(row.sql_ciphertext), binding(scope, queryId), scope.key()); }
    catch { throw new AppError('VALIDATION', 'Não foi possível ler o conteúdo desta consulta salva.'); }
    return { id:queryId, name:String(row.name), sql };
  });
}

export function saveQuery(headers: Headers, connectionId: string, revision: number, rawName: string, sql: string, expectedOwnerId?: string): Promise<SavedQuery> {
  return withQueries(headers, connectionId, revision, scope => {
    const id = randomUUID();
    const { name, nameKey } = availableName(scope, rawName, id);
    validateSql(sql);
    const count = scope.db.prepare('SELECT COUNT(*) AS total FROM console_saved_query WHERE connection_id=? AND user_id=?')
      .get(connectionId, scope.userId);
    if (Number(count?.total) >= 100) {
      throw new AppError('VALIDATION', 'Você atingiu o limite de 100 consultas salvas nesta conexão.');
    }
    const encrypted = encryptSetting(sql, binding(scope, id), scope.key());
    scope.db.prepare(`INSERT INTO console_saved_query(id,connection_id,user_id,name,name_key,sql_ciphertext)
      VALUES(?,?,?,?,?,?)`).run(id, connectionId, scope.userId, name, nameKey, encrypted);
    return { id, name };
  }, expectedOwnerId);
}

export function renameSavedQuery(headers: Headers, connectionId: string, revision: number, queryId: string, rawName: string): Promise<SavedQuery> {
  return withQueries(headers, connectionId, revision, scope => {
    if (!z.uuid().safeParse(queryId).success) unavailable();
    const { name, nameKey } = availableName(scope, rawName, queryId);
    const result = scope.db.prepare('UPDATE console_saved_query SET name=?,name_key=? WHERE connection_id=? AND user_id=? AND id=?')
      .run(name, nameKey, connectionId, scope.userId, queryId);
    if (!result.changes) unavailable();
    return { id:queryId, name };
  });
}

export function deleteSavedQuery(headers: Headers, connectionId: string, revision: number, queryId: string): Promise<null> {
  return withQueries(headers, connectionId, revision, ({ db, userId }) => {
    if (!z.uuid().safeParse(queryId).success) unavailable();
    const result = db.prepare('DELETE FROM console_saved_query WHERE connection_id=? AND user_id=? AND id=?')
      .run(connectionId, userId, queryId);
    if (!result.changes) unavailable();
    return null;
  });
}
