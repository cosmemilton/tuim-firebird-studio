import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, linkSync, mkdirSync, mkdtempDisposableSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { browseRootForInstallation, prepareBrowseRoot, readableBrowseRoot } from '../src/server/explorer-directories';
import { getContext } from '../src/server/auth';
import { browseDatabaseFiles, getExplorerOptions, getExplorerSettings, saveFirebirdClients, saveFolderNavigation } from '../src/server/explorer-settings';
import { hasFirebirdClient } from '../src/server/explorer-settings-schema';
import { acceptInvitation, ADMIN_EMAIL, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

test('clientes independentes e navegação local apenas em pastas autorizadas', async t => {
  const sandbox = mkdtempDisposableSync(path.join(tmpdir(), 'fb-explorer-'));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  const data = path.join(sandbox.path, 'console');
  const root = path.join(data, 'bancos');
  process.env.FIREBIRD_CONSOLE_DATA_DIR = data;
  const { auth, db } = await getContext();
  t.after(() => {
    db.close();
    if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
    sandbox.remove();
  });
  const password = randomUUID();
  await bootstrapAdministrator(password);
  async function login(email: string) {
    const response = await auth.api.signInEmail({ body: { email,password }, asResponse: true });
    return new Headers({ cookie: response.headers.getSetCookie().map(value => value.split(';', 1)[0]).join('; ') });
  }
  const admin = await login(ADMIN_EMAIL);
  const session = await currentSession(admin);
  const invitation = await issueInvitation(session.userId, 'operador@example.test', session.sessionId);
  await acceptInvitation(invitation.token, 'Operador', password);
  const support = await login('operador@example.test');
  const initial = await getExplorerSettings(admin);
  assert.equal(initial.enabled, false);
  assert.deepEqual(await getExplorerOptions(support), { clients: [{key:'default', name:'Padrão da instalação'}], browseRoot:null });
  await assert.rejects(getExplorerSettings(support), {code:'FORBIDDEN'});
  await assert.rejects(saveFirebirdClients(support, {clients:[],revision:0,password}), {code:'FORBIDDEN'});
  await assert.rejects(saveFolderNavigation(support, {enabled:true,revision:0,password}), {code:'FORBIDDEN'});
  await assert.rejects(browseDatabaseFiles(support, 'localhost', 3050, '', []), {code:'FORBIDDEN'});
  await assert.rejects(getExplorerOptions(new Headers()), {code:'UNAUTHENTICATED'});

  const client = {key:randomUUID(), name:'Firebird 4', path:'/opt/firebird/lib/libfbclient.so.4'};
  const input = {revision:initial.revision, clients:[client], password};
  await assert.rejects(saveFirebirdClients(admin, {...input,password:randomUUID()}), {code:'INVALID_CREDENTIALS'});
  await assert.rejects(saveFirebirdClients(admin, {...input,clients:[{...client,path:'relativo.dll'}]}), {code:'VALIDATION'});
  let saved = await saveFirebirdClients(admin, input);
  const toggle = (enabled: boolean) => saveFolderNavigation(admin, {enabled,revision:saved.revision,password});
  assert.equal(hasFirebirdClient(db, client.key), true);
  assert.deepEqual((await getExplorerOptions(support)).clients[1], {key:client.key,name:client.name});
  assert.equal(saved.usesInstallationFolder, true);
  assert.equal(existsSync(root), false);
  await assert.rejects(saveFirebirdClients(admin, input), {code:'CONFLICT'});
  await assert.rejects(saveFolderNavigation(admin, {enabled:true,revision:saved.revision,password:randomUUID()}), {code:'INVALID_CREDENTIALS'});
  await assert.rejects(saveFolderNavigation(admin, {enabled:true,revision:0,password}), {code:'CONFLICT'});
  assert.equal(existsSync(root), false);

  saved = await toggle(true);
  assert.equal(existsSync(root), true);
  assert.deepEqual(saved.clients, [client]);
  assert.equal('host' in saved || 'databaseRoot' in saved || 'root' in saved, false);
  const first = (await getExplorerOptions(support)).browseRoot;
  assert.ok(first);
  assert.deepEqual(Object.keys(first).sort(), ['id','label']);
  assert.equal(first.label, 'bancos');
  const browse = (segments:string[], host='localhost', port=3050, id=first.id) =>
    browseDatabaseFiles(support, host, port, id, segments);
  assert.deepEqual(await browse([]), {segments:[], directories:[], files:[]});

  const outside = path.join(sandbox.path, 'privada');
  mkdirSync(outside);
  mkdirSync(path.join(root, 'Filial'));
  writeFileSync(path.join(outside, 'PRIVADO.FDB'), '');
  writeFileSync(path.join(data, 'nao-publicado.fdb'), '');
  writeFileSync(path.join(root, 'outro.txt'), '');
  writeFileSync(path.join(root, 'Filial', 'Base.GDB'), '');
  writeFileSync(path.join(root, 'Dados.fdb'), '');
  linkSync(path.join(outside, 'PRIVADO.FDB'), path.join(root, 'link.fdb'));
  assert.deepEqual(await browse([]), {
    segments:[],directories:['Filial'],files:[{name:'Dados.fdb', database:path.join(root,'Dados.fdb')}],
  });
  for (const host of ['127.0.0.1','LocalHost','::1','[::1]']) {
    assert.deepEqual((await browse(['Filial'],host,3077)).files,
      [{name:'Base.GDB',database:path.join(root,'Filial','Base.GDB')}]);
  }
  for (const host of ['db.example','192.0.2.1','localhost.example','127.0.0.2','0.0.0.0','']) {
    await assert.rejects(browse([],host), {code:'FORBIDDEN'});
  }
  await assert.rejects(browse([], 'localhost', 0), {code:'FORBIDDEN'});
  await assert.rejects(browse([], 'localhost', 65536), {code:'FORBIDDEN'});
  await assert.rejects(browse([], 'localhost', 3050, outside), {code:'FORBIDDEN'});
  for (const segment of ['..', '.', 'a/b', 'a\\b', 'C:', 'CON', 'a.', 'a ', '']) {
    await assert.rejects(browse([segment]), {code:'VALIDATION'});
  }

  await t.test('não segue links ou junções', async linkTest => {
    try {
      symlinkSync(outside, path.join(root,'fora'), process.platform === 'win32' ? 'junction' : 'dir');
    } catch (error) {
      if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      linkTest.skip('A conta de teste não tem permissão de criar uma junção do Windows.');
      return;
    }
    assert.deepEqual((await browse([])).directories, ['Filial']);
    await assert.rejects(browse(['fora']), {code:'NOT_FOUND'});
  });

  saved = await toggle(false);
  await assert.rejects(browse([]), {code:'FORBIDDEN'});
  assert.equal(existsSync(path.join(root, 'Dados.fdb')), true);
  saved = await toggle(true);
  assert.equal((await browse([])).files[0].database, path.join(root,'Dados.fdb'));

  const legacy = db.prepare('UPDATE console_explorer_settings SET host=?,root=?,database_root=? WHERE id=1');
  legacy.run('remote.example', outside, '/servidor');
  assert.equal((await browse([])).files[0].database, path.join(root, 'Dados.fdb'));
  legacy.run('localhost', path.join(root,'Filial'), '/legado');
  await assert.rejects(browse([]), {code:'FORBIDDEN'});
  const narrow = (await getExplorerOptions(support)).browseRoot;
  assert.ok(narrow);
  assert.deepEqual((await browse([], 'localhost', 3050, narrow.id)).files,
    [{name:'Base.GDB', database:path.join(root,'Filial','Base.GDB')}]);
  await assert.rejects(browse(['..'], 'localhost', 3050, narrow.id), {code:'VALIDATION'});
  legacy.run('localhost', outside, '/legado');
  writeFileSync(path.join(outside, 'Historico.ib'), '');
  const previousFolder = (await getExplorerOptions(support)).browseRoot;
  assert.ok(previousFolder);
  assert.equal((await getExplorerSettings(admin)).usesInstallationFolder, false);
  assert.deepEqual((await browse([], 'localhost', 3050, previousFolder.id)).files,
    [{name:'Historico.ib',database:path.join(outside,'Historico.ib')}]);
  const missing = path.join(sandbox.path, 'ausente');
  for (const unsafe of [path.parse(data).root, data, sandbox.path, missing, 'relativa', path.join(root, 'fora')]) {
    legacy.run('localhost', unsafe, '');
    assert.equal((await getExplorerOptions(support)).browseRoot, null);
    await assert.rejects(toggle(true), {code:'NOT_FOUND'});
  }
  assert.equal(existsSync(missing), false);
  assert.equal(existsSync(path.join(outside, 'bancos')), false);
  saved = await toggle(false);
  assert.equal(db.prepare('SELECT root FROM console_explorer_settings WHERE id=1').get()!.root, path.join(root, 'fora'));
  db.prepare("INSERT INTO console_firebird_connection(id,owner_id,scope,name,environment,host,port,database_path,role_name,charset,client_key) VALUES(?,?,'personal','Registro','','db',3050,'DADOS','','UTF8',?)")
    .run(randomUUID(),session.userId,client.key);
  await assert.rejects(saveFirebirdClients(admin,{revision:saved.revision,clients:[],password}), {code:'CONFLICT'});
  await assert.rejects(saveFirebirdClients(admin,{revision:saved.revision,clients:[{...client,path:'/outro/libfbclient.so'}],password}), {code:'CONFLICT'});
  saved = await saveFirebirdClients(admin,{revision:saved.revision,clients:[{...client,name:'Firebird homologado'}],password});
  assert.equal(saved.clients[0].key, client.key);
  assert.equal(saved.enabled,false);
  await assert.rejects(browse([]), {code:'FORBIDDEN'});
  db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
  await assert.rejects(getExplorerSettings(admin), {code:'MFA_REQUIRED'});
  await assert.rejects(getExplorerOptions(support), {code:'MFA_REQUIRED'});
  await assert.rejects(toggle(true), {code:'MFA_REQUIRED'});
  await assert.rejects(browse([]), {code:'MFA_REQUIRED'});
});

test('arquivo no lugar da pasta e junções na raiz ou nos ancestrais bloqueiam a navegação', async t => {
  const sandbox = mkdtempDisposableSync(path.join(tmpdir(), 'fb-pastas-'));
  t.after(() => sandbox.remove());
  const local = path.join(sandbox.path, 'local');
  const outside = path.join(sandbox.path, 'externa');
  const collision = path.join(sandbox.path, 'ocupada');
  for (const dir of [local, outside, collision]) mkdirSync(dir);
  const install = (dir: string) => browseRootForInstallation(dir, '', '')!;
  writeFileSync(path.join(collision, 'bancos'), '');
  await assert.rejects(prepareBrowseRoot(install(collision)), {code:'NOT_FOUND'});
  assert.equal(await readableBrowseRoot(install(collision)), null);
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(outside, path.join(local, 'bancos'), kind);
  await assert.rejects(prepareBrowseRoot(install(local)), {code:'NOT_FOUND'});
  assert.equal(await readableBrowseRoot(install(local)), null);
  const alias = path.join(sandbox.path, 'alias');
  symlinkSync(outside, alias, kind);
  await assert.rejects(prepareBrowseRoot(install(alias)), {code:'NOT_FOUND'});
  assert.equal(existsSync(path.join(outside, 'bancos')), false);
});
