import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { ConnectionCredentials, ConnectionFields, ConnectionInput, FirebirdConnection, FirebirdExplorerState, FirebirdLogin } from '@/lib/firebird-connections';
import { checkSession } from './access';
import { isElectronDesktop } from './electron-mode';
import { getContext } from './auth';
import { hasFirebirdClient } from './explorer-settings-schema';
import { probeFirebirdConnection, type FirebirdProbeOptions } from './firebird-probe';
import { currentSession } from './mfa';
import { decryptSetting, encryptSetting, settingsKey } from './settings-crypto';
import { transaction } from './storage';

const text = (max: number) => z.string().max(max).regex(/^[^\x00-\x1f\x7f]*$/).trim();
const userId = text(256).min(1);
const passwordField = z.string().max(2048).regex(/^[^\x00]*$/);
const loginSchema = z.object({ username: text(255).min(1), password: passwordField.min(1) });
const credentialsSchema = z.object({
  username: text(255), password: passwordField, clearPassword: z.boolean().optional(),
}).refine(value => !value.password || (value.username.length > 0 && !value.clearPassword));
const fieldsSchema = z.object({
  id: z.uuid().optional(), revision: z.number().int().positive().optional(),
  scope: z.enum(['personal', 'shared']), name: text(150).min(1), environment: text(150),
  host: text(255).min(1), port: z.number().int().min(1).max(65535),
  database: text(2048).min(1), role: text(255), charset: text(63).regex(/^[a-zA-Z][a-zA-Z0-9_]*$/).toUpperCase(),
  clientKey: text(255).min(1), shareUserIds: z.array(userId), credentials: credentialsSchema.optional(),
});
const draftSchema = fieldsSchema.extend({
  name: text(150).default(''), environment: text(150).default(''), shareUserIds: fieldsSchema.shape.shareUserIds.default([]),
});

function normalizeHost(value: string) {
  const host = value.toLowerCase().replace(/\.$/, '');
  if (isIP(host)) return host;
  if (host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6) return host.slice(1, -1);
  if (host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new AppError('VALIDATION', 'Informe o nome ou IP do servidor Firebird.');
  }
  return host;
}

function normalizeInput(input: ConnectionInput, purpose: 'save' | 'test' = 'save') {
  const result = (purpose === 'test' ? draftSchema : fieldsSchema).safeParse(input);
  if (!result.success) throw new AppError('VALIDATION', purpose === 'test'
    ? 'Confira o servidor, a porta, o caminho ou alias, o charset e as credenciais Firebird.'
    : 'Confira o nome, servidor, porta, banco, charset e demais dados do registro.');
  const data = result.data;
  if (isElectronDesktop() && (data.scope !== 'personal' || data.shareUserIds.length)) {
    throw new AppError('FORBIDDEN', 'O aplicativo desktop aceita apenas conexões pessoais.');
  }
  if (Boolean(data.id) !== Boolean(data.revision)) throw new AppError('VALIDATION', 'Reabra o registro para editar a versão atual.');
  const absolutePath = /^(?:\/|[a-zA-Z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/.test(data.database);
  if (!absolutePath && /[\\/:]/.test(data.database)) {
    throw new AppError('VALIDATION', 'Informe o caminho absoluto do banco no servidor Firebird ou o alias configurado nele.');
  }
  if (data.scope === 'personal' && data.shareUserIds.length) throw new AppError('VALIDATION', 'A seleção de usuários exige um registro compartilhado.');
  return { ...data, host: normalizeHost(data.host), shareUserIds: [...new Set(data.shareUserIds)] };
}

const selectVisible = `
  SELECT c.id,c.name,c.environment,c.host,c.port,c.database_path,c.role_name,c.charset,c.client_key,c.scope,c.revision,
    c.owner_id=$viewer AS can_manage,
    CASE WHEN c.scope='shared' AND c.owner_id=$viewer THEN
      (SELECT json_group_array(g.user_id ORDER BY g.user_id) FROM console_firebird_grant g WHERE g.connection_id=c.id)
    ELSE '[]' END AS recipients,
    COALESCE(mine.username,'') AS username, COALESCE(mine.password_ciphertext<>'',0) AS has_password
  FROM console_firebird_connection c
  LEFT JOIN console_firebird_credential mine ON mine.connection_id=c.id AND mine.user_id=$viewer
  WHERE (c.owner_id=$viewer OR (c.scope='shared' AND EXISTS(
    SELECT 1 FROM console_firebird_grant g WHERE g.connection_id=c.id AND g.user_id=$viewer
  )))`;

function visibleConnections() {
  return isElectronDesktop() ? selectVisible + " AND c.scope='personal'" : selectVisible;
}

function toConnection(row: Record<string, SQLOutputValue>): FirebirdConnection {
  return {
    id: String(row.id), revision: Number(row.revision), scope: row.scope as FirebirdConnection['scope'],
    name: String(row.name), environment: String(row.environment), host: String(row.host), port: Number(row.port),
    database: String(row.database_path), role: String(row.role_name), charset: String(row.charset), clientKey: String(row.client_key),
    canManage: Boolean(row.can_manage), shareUserIds: JSON.parse(String(row.recipients)) as string[],
    username: String(row.username), hasPassword: Boolean(row.has_password),
  };
}

function visibleRecord(db: DatabaseSync, viewer: string, id: string) {
  if (typeof id !== 'string') throw new AppError('VALIDATION', 'Informe um registro válido.');
  const row = db.prepare(visibleConnections() + ' AND c.id=$id').get({ viewer, id });
  if (!row) throw new AppError('NOT_FOUND', 'Registro de conexão indisponível.');
  return toConnection(row);
}

function requireManager(record: FirebirdConnection, viewerRole: string) {
  if (!record.canManage || (record.scope === 'shared' && viewerRole !== 'admin')) {
    throw new AppError('FORBIDDEN', 'Você não pode alterar este registro de conexão.');
  }
}

function requireRevision(record: FirebirdConnection, expected: number) {
  if (record.revision !== expected) throw new AppError('CONFLICT', 'O registro mudou. Atualize o explorador antes de continuar.');
}

function destination(record: ConnectionFields) {
  return JSON.stringify([record.host, record.port, record.database, record.clientKey]);
}

function passwordBinding(id: string, viewer: string, fields: ConnectionFields, username: string) {
  return JSON.stringify([id, viewer, destination(fields), username]);
}

function writeCredentials(db: DatabaseSync, viewer: string, id: string, fields: ConnectionFields, input: ConnectionCredentials, key: Buffer) {
  if (!input.username) {
    db.prepare('DELETE FROM console_firebird_credential WHERE connection_id=? AND user_id=?').run(id, viewer);
    return;
  }
  const binding = passwordBinding(id, viewer, fields, input.username);
  const cipher = input.password ? encryptSetting(input.password, binding, key) : '';
  db.prepare(`INSERT INTO console_firebird_credential(connection_id,user_id,username,password_ciphertext) VALUES (?,?,?,?)
    ON CONFLICT(connection_id,user_id) DO UPDATE SET username=excluded.username,password_ciphertext=
      CASE WHEN ? OR username<>excluded.username OR excluded.password_ciphertext<>'' THEN excluded.password_ciphertext
           ELSE password_ciphertext END`).run(id, viewer, input.username, cipher, input.clearPassword ? 1 : 0);
}

function updateGrants(db: DatabaseSync, id: string, recipients: string[]) {
  const wanted = JSON.stringify(recipients);
  const invalid = db.prepare(`SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(
    SELECT 1 FROM console_member m WHERE m.user_id=j.value AND m.role='support') LIMIT 1`).get(wanted);
  if (invalid) throw new AppError('VALIDATION', 'Selecione usuários de suporte que já ativaram a conta no console.');
  db.prepare(`DELETE FROM console_firebird_grant WHERE connection_id=? AND user_id NOT IN (SELECT value FROM json_each(?))`).run(id, wanted);
  db.prepare(`INSERT OR IGNORE INTO console_firebird_grant(connection_id,user_id) SELECT ?,value FROM json_each(?)`).run(id, wanted);
}

export async function getFirebirdExplorer(headers: Headers): Promise<FirebirdExplorerState> {
  const { userId, sessionId } = await currentSession(headers);
  const { db } = await getContext();
  const { viewer } = checkSession(db, userId, sessionId);
  const connections = db.prepare(visibleConnections() + ' ORDER BY c.environment COLLATE NOCASE,c.name COLLATE NOCASE,c.id')
    .all({ viewer: userId }).map(toConnection);
  const users = !isElectronDesktop() && viewer.role === 'admin' ? db.prepare(`SELECT u.id,u.name,u.email FROM console_member m JOIN "user" u ON u.id=m.user_id
    WHERE m.role='support' ORDER BY u.name COLLATE NOCASE,u.email`).all().map(row => ({
    id: String(row.id), name: String(row.name), email: String(row.email),
  })) : [];
  return { connections, users };
}

function credentialsForTest(db: DatabaseSync, userId: string, record: FirebirdConnection, key: Buffer, temporary?: FirebirdLogin): FirebirdLogin {
  if (temporary !== undefined) {
    const login = loginSchema.safeParse(temporary);
    if (!login.success) throw new AppError('VALIDATION', 'Informe o usuário e a senha Firebird para testar a conexão.');
    return login.data;
  }
  const saved = db.prepare('SELECT username,password_ciphertext FROM console_firebird_credential WHERE connection_id=? AND user_id=?')
    .get(record.id, userId);
  if (!saved?.username || !saved.password_ciphertext) {
    throw new AppError('VALIDATION', 'Informe suas credenciais Firebird para testar a conexão.');
  }
  const username = String(saved.username);
  try {
    const password = decryptSetting(String(saved.password_ciphertext), passwordBinding(record.id, userId, record, username), key);
    return { username, password };
  } catch {
    throw new AppError('VALIDATION', 'Não foi possível ler a senha salva. Atualize a senha em Minhas credenciais.');
  }
}

export function authorizedRecord(db: DatabaseSync, session: { userId: string; sessionId: string }, id: string, revision: number) {
  checkSession(db, session.userId, session.sessionId);
  const record = visibleRecord(db, session.userId, id);
  requireRevision(record, revision);
  return record;
}

function clientLibrary(db: DatabaseSync, clientKey: string) {
  const library = db.prepare('SELECT path FROM console_firebird_client WHERE key=?').get(clientKey);
  if (!library) throw new AppError('VALIDATION', 'O perfil de cliente Firebird selecionado está indisponível.');
  return library.path ? String(library.path) : null;
}

export async function checkFirebirdResultAccess(headers: Headers, id: string, revision: number, expectedOwnerId?: string): Promise<null> {
  const session = await currentSession(headers);
  // A cached private draft must not follow a change of account in another browser tab.
  if (expectedOwnerId !== undefined && expectedOwnerId !== session.userId) {
    throw new AppError('FORBIDDEN', 'A conta ativa mudou. Abra a conexão novamente.');
  }
  const { db } = await getContext();
  authorizedRecord(db, session, id, revision);
  return null;
}

export async function withFirebirdAccess<T>(headers: Headers, id: string, revision: number, temporary: FirebirdLogin | undefined,
  operation: (options: FirebirdProbeOptions, authorizeCommit: () => void) => Promise<T>): Promise<T> {
  const session = await currentSession(headers);
  const { db, auth } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'firebird-password');
  const options = transaction(db, () => {
    const record = authorizedRecord(db, session, id, revision);
    const { host, port, database, role, charset } = record;
    return { host, port, database, role, charset, libraryPath: clientLibrary(db, record.clientKey),
      ...credentialsForTest(db, session.userId, record, key, temporary) };
  });
  let commitAuthorized = false;
  const authorizeCommit = () => {
    authorizedRecord(db, session, id, revision);
    commitAuthorized = true;
  };
  try {
    return await operation(options, authorizeCommit);
  } finally {
    // Sharing or the session may change while the native client is waiting for Firebird.
    try {
      authorizedRecord(db, session, id, revision);
    } catch (error) {
      if (commitAuthorized && error instanceof AppError) {
        throw new AppError(error.code, error.message + ' A confirmação já havia sido autorizada. Verifique o banco antes de repetir a operação.');
      }
      throw error;
    }
  }
}

export async function testFirebirdConnection(headers: Headers, id: string, revision: number, temporary?: FirebirdLogin,
  probe = probeFirebirdConnection): Promise<null> {
  await withFirebirdAccess(headers, id, revision, temporary, options => probe(options));
  return null;
}

function authorizeConnectionForm(db: DatabaseSync, session: { userId: string; sessionId: string }, data: ConnectionInput) {
  const { viewer } = checkSession(db, session.userId, session.sessionId);
  if (data.scope === 'shared' && viewer.role !== 'admin') throw new AppError('FORBIDDEN', 'Apenas o Administrator pode compartilhar conexões.');
  if (!data.id) return;
  const record = visibleRecord(db, session.userId, data.id);
  requireManager(record, viewer.role);
  requireRevision(record, data.revision!);
  return record;
}

function draftLogin(db: DatabaseSync, userId: string, data: ConnectionInput, record: FirebirdConnection | undefined, key: Buffer): FirebirdLogin {
  const credentials = data.credentials;
  if (credentials?.clearPassword) {
    throw new AppError('VALIDATION', 'Para testar, desmarque “Remover senha salva” e informe a senha ou use a senha salva.');
  }
  if (credentials?.password) return { username: credentials.username, password: credentials.password };
  // Never send a saved password to a different target, client or Firebird identity.
  if (record?.hasPassword && credentials?.username === record.username && destination(record) === destination(data)) {
    return credentialsForTest(db, userId, record, key);
  }
  throw new AppError('VALIDATION', 'Informe o usuário e a senha Firebird para testar a conexão.');
}

export async function testFirebirdDraft(headers: Headers, input: ConnectionInput, probe = probeFirebirdConnection): Promise<null> {
  const session = await currentSession(headers);
  const { db, auth } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'firebird-password');
  const data = normalizeInput(input, 'test');
  const options = transaction(db, () => {
    const record = authorizeConnectionForm(db, session, data);
    const { host, port, database, role, charset } = data;
    return { host, port, database, role, charset, libraryPath: clientLibrary(db, data.clientKey),
      ...draftLogin(db, session.userId, data, record, key) };
  });
  try {
    await probe(options);
    return null;
  } finally {
    authorizeConnectionForm(db, session, data);
    if (clientLibrary(db, data.clientKey) !== options.libraryPath) {
      throw new AppError('CONFLICT', 'O cliente Firebird mudou. Confira o perfil e teste novamente.');
    }
  }
}

export async function saveFirebirdConnection(headers: Headers, rawInput: ConnectionInput): Promise<FirebirdConnection> {
  const { userId, sessionId } = await currentSession(headers);
  const { db, auth } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'firebird-password');
  const data = normalizeInput(rawInput);
  return transaction(db, () => {
    const old = authorizeConnectionForm(db, { userId, sessionId }, data);
    if (!hasFirebirdClient(db, data.clientKey)) throw new AppError('VALIDATION', 'Selecione um cliente Firebird disponível na instalação.');
    const id = data.id ?? randomUUID();
    const values = [data.name, data.environment, data.host, data.port, data.database, data.role, data.charset, data.clientKey];
    if (old) {
      if (destination(old) !== destination(data)) db.prepare('DELETE FROM console_firebird_credential WHERE connection_id=?').run(id);
      db.prepare(`UPDATE console_firebird_connection SET name=?,environment=?,host=?,port=?,database_path=?,role_name=?,charset=?,client_key=?,
        scope=?,revision=revision+1 WHERE id=?`).run(...values, data.scope, id);
    } else {
      db.prepare(`INSERT INTO console_firebird_connection (name,environment,host,port,database_path,role_name,charset,client_key,id,owner_id,scope)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`).run(...values, id, userId, data.scope);
    }
    updateGrants(db, id, data.shareUserIds);
    if (data.credentials) writeCredentials(db, userId, id, data, data.credentials, key);
    return visibleRecord(db, userId, id);
  });
}

export async function removeFirebirdConnection(headers: Headers, id: string, revision: number): Promise<null> {
  const { userId, sessionId } = await currentSession(headers);
  const { db } = await getContext();
  return transaction(db, () => {
    const { viewer } = checkSession(db, userId, sessionId);
    const record = visibleRecord(db, userId, id);
    requireManager(record, viewer.role);
    requireRevision(record, revision);
    db.prepare('DELETE FROM console_firebird_connection WHERE id=?').run(id);
    return null;
  });
}

export async function saveFirebirdCredentials(headers: Headers, id: string, revision: number, input: ConnectionCredentials): Promise<FirebirdConnection> {
  const { userId, sessionId } = await currentSession(headers);
  const { db, auth } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'firebird-password');
  const credentials = credentialsSchema.safeParse(input);
  if (!credentials.success) throw new AppError('VALIDATION', 'Confira o usuário Firebird e a senha informada.');
  return transaction(db, () => {
    checkSession(db, userId, sessionId);
    const record = visibleRecord(db, userId, id);
    requireRevision(record, revision);
    writeCredentials(db, userId, id, record, credentials.data, key);
    return visibleRecord(db, userId, id);
  });
}
