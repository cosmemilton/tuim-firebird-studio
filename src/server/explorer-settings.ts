import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { canBrowseDatabase, type SaveFirebirdClients, type SaveFolderNavigation, type DirectoryPage, type ExplorerOptions, type ExplorerSettings } from '@/lib/explorer-settings';
import { absoluteDirectory, browseRootForInstallation, listDatabaseFiles, prepareBrowseRoot, readableBrowseRoot } from './explorer-directories';
import { checkSession } from './access';
import { personalDesktop } from './desktop-access';
import { isElectronDesktop } from './electron-mode';
import { getContext } from './auth';
import { confirmCurrentPassword } from './confirm-password';
import { currentSession } from './mfa';
import { consoleDataDirectory, transaction } from './storage';

const field = (length: number) => z.string().max(length).regex(/^[^\x00-\x1f\x7f]*$/).trim();
const confirmation = {
  revision: z.number().int().nonnegative(),
  password: z.string().min(1).max(128),
};
const navigationSchema = z.strictObject({ ...confirmation, enabled: z.boolean() });
const clientsSchema = z.strictObject({
  ...confirmation,
  clients: z.array(z.strictObject({ key: z.uuid(), name: field(100).min(1), path: field(4096).min(1) })),
});

function navigation(db: DatabaseSync) {
  const row = db.prepare('SELECT enabled,host,root,revision FROM console_explorer_settings WHERE id=1').get()!;
  const root = browseRootForInstallation(consoleDataDirectory(), String(row.host), String(row.root));
  return { enabled: Boolean(row.enabled), revision: Number(row.revision), root };
}

function readSettings(db: DatabaseSync): ExplorerSettings {
  const { enabled, revision, root } = navigation(db);
  const clients = db.prepare("SELECT key,name,path FROM console_firebird_client WHERE key <> 'default' ORDER BY name COLLATE NOCASE,key").all();
  return {
    enabled, revision, usesInstallationFolder: root?.dedicated ?? false,
    ...(personalDesktop(db) && { desktopBrowse: true }),
    clients: clients.map(item => ({ key: String(item.key), name: String(item.name), path: String(item.path) })),
  };
}

async function viewerContext(headers: Headers, adminOnly = false) {
  const session = await currentSession(headers);
  const { db } = await getContext();
  const reauthorize = () => {
    const viewer = checkSession(db, session.userId, session.sessionId).viewer;
    if (adminOnly && viewer.role !== 'admin') throw new AppError('FORBIDDEN', 'Apenas o Administrator pode configurar o explorador.');
  };
  reauthorize();
  return { db, session, reauthorize };
}

export async function getExplorerSettings(headers: Headers) {
  const { db } = await viewerContext(headers, true);
  return readSettings(db);
}

export async function getExplorerOptions(headers: Headers): Promise<ExplorerOptions> {
  const { db, reauthorize } = await viewerContext(headers);
  const { enabled, root, revision } = navigation(db);
  const desktop = isElectronDesktop();
  const available = !desktop && enabled && root ? await readableBrowseRoot(root) : null;
  reauthorize();
  const clients = db.prepare("SELECT key,name FROM console_firebird_client ORDER BY (key='default') DESC,name COLLATE NOCASE,key").all();
  const unchanged = navigation(db).revision === revision;
  return {
    clients: clients.map(client => ({ key: String(client.key), name: String(client.name) })),
    browseRoot: available && unchanged ? available : null,
    ...((desktop || enabled) && unchanged && { navigationEnabled: true }),
    ...((desktop || enabled) && unchanged && personalDesktop(db) && { desktopBrowse: true }),
  };
}

function validateClients(input: SaveFirebirdClients) {
  const names = new Set(['padrão da instalação']);
  const keys = new Set<string>();
  for (const client of input.clients) {
    if (!absoluteDirectory(client.path) || !/\.(?:dll|so(?:\.\d+)*|dylib)$/i.test(client.path)) {
      throw new AppError('VALIDATION', 'Informe o caminho absoluto da biblioteca de cada cliente Firebird.');
    }
    if (names.has(client.name.toLowerCase()) || keys.has(client.key)) throw new AppError('VALIDATION', 'Use um nome distinto para cada cliente Firebird.');
    names.add(client.name.toLowerCase());
    keys.add(client.key);
  }
}

function checkRevision(saved: number, requested: number) {
  if (saved !== requested) throw new AppError('CONFLICT', 'A configuração mudou em outra sessão. Recarregue a página para editar a versão atual.');
}

export async function saveFirebirdClients(headers: Headers, raw: SaveFirebirdClients) {
  const { db, session, reauthorize } = await viewerContext(headers, true);
  const parsed = clientsSchema.safeParse(raw);
  if (!parsed.success) throw new AppError('VALIDATION', 'Confira os perfis de cliente e a senha atual.');
  const input = parsed.data;
  validateClients(input);
  await confirmCurrentPassword(headers, session.userId, input.password);
  return transaction(db, () => {
    reauthorize();
    const saved = readSettings(db);
    checkRevision(saved.revision, input.revision);
    const updates = new Map(input.clients.map(profile => [profile.key, profile]));
    const used = db.prepare('SELECT 1 FROM console_firebird_connection WHERE client_key=? LIMIT 1');
    for (const client of saved.clients) {
      const next = updates.get(client.key);
      if (next?.path !== client.path && used.get(client.key)) {
        throw new AppError('CONFLICT', 'Este perfil está em uso. Para removê-lo ou trocar a biblioteca, altere primeiro as conexões que o utilizam.');
      }
      if (!next) db.prepare('DELETE FROM console_firebird_client WHERE key=?').run(client.key);
    }
    const upsert = db.prepare('INSERT INTO console_firebird_client(key,name,path) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET name=excluded.name,path=excluded.path');
    for (const { key, name, path: library } of input.clients) upsert.run(key, name, library);
    db.prepare('UPDATE console_explorer_settings SET revision=revision+1 WHERE id=1').run();
    return readSettings(db);
  });
}

export async function saveFolderNavigation(headers: Headers, raw: SaveFolderNavigation) {
  const { db, session, reauthorize } = await viewerContext(headers, true);
  const parsed = navigationSchema.safeParse(raw);
  if (!parsed.success) throw new AppError('VALIDATION', 'Confira a opção de navegação e a senha atual.');
  const { enabled, revision, password } = parsed.data;
  await confirmCurrentPassword(headers, session.userId, password);
  reauthorize();
  const current = navigation(db);
  checkRevision(current.revision, revision);
  if (enabled) await prepareBrowseRoot(current.root);
  return transaction(db, () => {
    reauthorize();
    checkRevision(navigation(db).revision, revision);
    db.prepare('UPDATE console_explorer_settings SET enabled=?,revision=revision+1 WHERE id=1').run(enabled ? 1 : 0);
    return readSettings(db);
  });
}

export async function browseDatabaseFiles(headers: Headers, host: string, port: number, rootId: string, segments: string[]): Promise<DirectoryPage> {
  const { db, reauthorize } = await viewerContext(headers);
  const { enabled, root, revision } = navigation(db);
  if (isElectronDesktop() || !enabled || !root || root.id !== rootId || !canBrowseDatabase({ browseRoot: root }, host, port)) {
    throw new AppError('FORBIDDEN', 'A navegação por pastas não está disponível para este servidor ou pasta.');
  }
  const page = await listDatabaseFiles(root, segments);
  reauthorize();
  const latest = navigation(db);
  if (!latest.enabled || latest.revision !== revision || latest.root?.id !== rootId) {
    throw new AppError('CONFLICT', 'A configuração mudou. Reabra o formulário para atualizar as pastas disponíveis.');
  }
  return page;
}
