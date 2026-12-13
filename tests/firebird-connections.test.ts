import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import type { ConnectionInput } from '../src/lib/firebird-connections';
import { temporaryConsole } from './temporary-console';
import { checkFirebirdResultAccess, getFirebirdExplorer, removeFirebirdConnection, saveFirebirdConnection, saveFirebirdCredentials, testFirebirdConnection, testFirebirdDraft, withFirebirdAccess } from '../src/server/firebird-connections';
import { checkFirebirdComparisonAccess } from '../src/server/firebird-compare';
import { mutateFirebirdTable, validatedChange } from '../src/server/firebird-mutation';
import type { FirebirdProbeOptions } from '../src/server/firebird-probe';
import { catalogAccounts } from './catalog-accounts';
import { decryptSetting, settingsKey } from '../src/server/settings-crypto';

test('alteração exige confirmação literal, parâmetros estruturados e expectativa da linha original', () => {
  const invalid = { code: 'VALIDATION' };
  assert.throws(() => validatedChange('CLIENTES', { op:'clear' }, 'clientes'), invalid);
  assert.throws(() => validatedChange('CLIENTES', { op:'dropTable' }, ''), invalid);
  assert.throws(() => validatedChange('CLIENTES', { op:'delete', original:{} }, 'CLIENTES'), invalid);
  assert.throws(() => validatedChange('CLIENTES', { op:'update', original:{ ID:'1' }, values:{} }, 'CLIENTES'), invalid);
  assert.throws(() => validatedChange('CLIENTES', { op:'addColumn', type:'VARCHAR', name:'NOME' }, 'CLIENTES'), invalid);
  assert.throws(() => validatedChange('CLIENTES', { op:'createView', name:'V1', columns:['ID','ID'] }, 'CLIENTES'), invalid);
  const arbitrarySql = { op:'clear' as const, sql:'DELETE FROM T' };
  assert.throws(() => validatedChange('CLIENTES', arbitrarySql, 'CLIENTES'), invalid);
  const change = { op:'insert' as const, values:{ ID:'9007199254740993', NOME:"d'Ávila" } };
  assert.deepEqual(validatedChange('CLIENTES', change, 'CLIENTES'), change);
});

test('catálogo de conexões Firebird por usuário', async t => {
  const { db, auth, directory: dir } = await temporaryConsole(t, 'firebird-catalog-');
  const password = randomUUID();
  const { admin, activate } = await catalogAccounts(auth, password);
  const alice = await activate('alice');
  const bob = await activate('bob');
  const defaults: ConnectionInput = {
    scope: 'personal', name: 'Laboratório', environment: 'Homologação', host: 'Fb.Example.Test', port: 3050,
    database: 'FATURAMENTO', role: 'SUPORTE', charset: 'win1252', clientKey: 'default', shareUserIds: [],
  };

  await t.test('registro pessoal permanece privado inclusive em relação ao administrador; desfazer cadastro só atinge o catálogo', async () => {
    const path = join(dir.path, 'verificar.fdb');
    writeFileSync(path, 'arquivo de demonstração');
    const item = await saveFirebirdConnection(alice.headers, { ...defaults, database: path });
    assert.equal(item.revision, 1);
    assert.equal(item.charset, 'WIN1252');
    assert.equal(item.host, 'fb.example.test');
    assert.equal(item.role, 'SUPORTE');
    for (const viewer of [admin, bob]) {
      assert.deepEqual((await getFirebirdExplorer(viewer.headers)).connections, []);
      await assert.rejects(removeFirebirdConnection(viewer.headers, item.id, item.revision), { code: 'NOT_FOUND' });
      await assert.rejects(saveFirebirdConnection(viewer.headers, { ...item, name: 'tentativa' }), { code: 'NOT_FOUND' });
      await assert.rejects(saveFirebirdCredentials(viewer.headers, item.id, item.revision, { username: 'X', password }), { code: 'NOT_FOUND' });
    }
    assert.deepEqual((await getFirebirdExplorer(alice.headers)).users, []);
    assert.equal((await getFirebirdExplorer(admin.headers)).users.length, 2);
    await assert.rejects(saveFirebirdConnection(alice.headers, { ...defaults, scope: 'shared', shareUserIds: [bob.userId] }), { code: 'FORBIDDEN' });
    await assert.rejects(saveFirebirdConnection(alice.headers, { ...item, scope: 'shared', shareUserIds: [bob.userId] }), { code: 'FORBIDDEN' });
    for (const invalid of [{ port: 0 }, { host: 'exemplo/3050' }, { database: 'relativo/arquivo.fdb' },
      { clientKey: '/lib/externa' }, { scope: 'personal' as const, shareUserIds: [bob.userId] }]) {
      await assert.rejects(saveFirebirdConnection(alice.headers, { ...defaults, ...invalid }), { code: 'VALIDATION' });
    }
    const update = await saveFirebirdConnection(alice.headers, { ...item, name: 'Atualizado' });
    await assert.rejects(removeFirebirdConnection(alice.headers, item.id, item.revision), { code: 'CONFLICT' });
    await removeFirebirdConnection(alice.headers, item.id, update.revision);
    assert.equal(readFileSync(path, 'utf8'), 'arquivo de demonstração');
  });

  await t.test('baixar a comparação exige a conta original e as duas revisões ainda autorizadas, sem login Firebird', async () => {
    const shared = { ...defaults, scope: 'shared' as const, shareUserIds: [alice.userId, bob.userId] };
    const one = await saveFirebirdConnection(admin.headers, { ...shared, name: 'Um' });
    const two = await saveFirebirdConnection(admin.headers, { ...shared, name: 'Dois', database: 'OUTRO' });
    const a = { id: one.id, revision: one.revision }, b = { id: two.id, revision: two.revision };
    const check = checkFirebirdComparisonAccess;
    assert.equal(await check(alice.headers, a, b, alice.userId), null);
    await assert.rejects(check(bob.headers, a, b, alice.userId), { code: 'FORBIDDEN' });
    await assert.rejects(check(alice.headers, a, a, alice.userId), { code: 'VALIDATION' });
    await assert.rejects(check(alice.headers, one, b, alice.userId), { code: 'VALIDATION' });
    const revised = await saveFirebirdConnection(admin.headers, { ...two, shareUserIds: [bob.userId] });
    await assert.rejects(check(bob.headers, a, b, bob.userId), { code: 'CONFLICT' });
    for (const [left, right] of [[a, b], [b, a]]) {
      await assert.rejects(check(alice.headers, left, right, alice.userId), { code: 'NOT_FOUND' });
    }
    await removeFirebirdConnection(admin.headers, one.id, one.revision);
    await removeFirebirdConnection(admin.headers, two.id, revised.revision);
  });

  await t.test('o Administrator pode compartilhar um registro pessoal próprio e devolvê-lo a pessoal', async () => {
    const personal = await saveFirebirdConnection(admin.headers, { ...defaults, credentials: { username: 'DONO', password: randomUUID() } });
    const shared = await saveFirebirdConnection(admin.headers, { ...personal, scope: 'shared', shareUserIds: [alice.userId] });
    assert.equal(shared.id, personal.id);
    assert.equal(shared.hasPassword, true);
    const assigned = (await getFirebirdExplorer(alice.headers)).connections[0];
    assert.equal(assigned.id, shared.id);
    assert.equal(assigned.username, '');
    await saveFirebirdCredentials(alice.headers, assigned.id, assigned.revision, { username: 'ALICE', password: randomUUID() });
    const unshared = await saveFirebirdConnection(admin.headers, { ...shared, scope: 'personal', shareUserIds: [] });
    assert.equal(unshared.username, 'DONO');
    assert.equal(unshared.hasPassword, true);
    assert.deepEqual((await getFirebirdExplorer(alice.headers)).connections, []);
    assert.equal(db.prepare('SELECT 1 FROM console_firebird_credential WHERE connection_id=? AND user_id=?').get(shared.id, alice.userId), undefined);
    await removeFirebirdConnection(admin.headers, personal.id, unshared.revision);
  });

  await t.test('compartilhamento individual, credenciais privadas e mudanças de destino são atômicas', async () => {
    const ownerSecret = randomUUID(), privateSecret = randomUUID();
    const item = await saveFirebirdConnection(admin.headers, { ...defaults, name: 'Comercial', scope: 'shared',
      shareUserIds: [alice.userId], credentials: { username: 'ADMIN_FB', password: ownerSecret } });
    let view = (await getFirebirdExplorer(alice.headers)).connections[0];
    assert.equal(view.id, item.id);
    assert.equal(view.canManage, false);
    assert.deepEqual(view.shareUserIds, []);
    assert.equal(view.username, '');
    assert.equal(view.hasPassword, false);
    assert.equal((await getFirebirdExplorer(bob.headers)).connections.length, 0);
    await assert.rejects(removeFirebirdConnection(alice.headers, item.id, item.revision), { code: 'FORBIDDEN' });
    await assert.rejects(saveFirebirdConnection(alice.headers, { ...view, scope: 'personal' }), { code: 'FORBIDDEN' });
    const saveMine = (username: string, secret: string) => saveFirebirdCredentials(alice.headers, item.id, item.revision, { username, password: secret });
    const ownCredential = () => db.prepare('SELECT password_ciphertext FROM console_firebird_credential WHERE connection_id=? AND user_id=?')
      .get(item.id, alice.userId)?.password_ciphertext as string;
    view = await saveMine('ALICE_FB', privateSecret);
    assert.equal(view.hasPassword, true);
    assert.equal(JSON.stringify(view).includes(privateSecret), false);
    const cipher = ownCredential();
    const key = settingsKey((await auth.$context).secret, 'firebird-password');
    const target = JSON.stringify([item.host, item.port, item.database, item.clientKey]);
    assert.equal(decryptSetting(cipher, JSON.stringify([item.id, alice.userId, target, view.username]), key), privateSecret);
    assert.throws(() => decryptSetting(cipher, JSON.stringify([item.id, admin.userId, target, view.username]), key));
    assert.equal((await saveMine('ALICE_FB', '')).hasPassword, true);
    assert.equal(ownCredential(), cipher);
    assert.equal((await saveMine('OUTRO', '')).hasPassword, false);
    await saveMine('ALICE_FB', privateSecret);
    const before = (await getFirebirdExplorer(admin.headers)).connections[0];
    assert.equal(before.username, 'ADMIN_FB');
    assert.equal(before.hasPassword, true);
    await assert.rejects(saveFirebirdConnection(admin.headers, { ...item, host: 'host-invalido-para-grupo',
      shareUserIds: [randomUUID()] }), { code: 'VALIDATION' });
    assert.equal((await getFirebirdExplorer(alice.headers)).connections[0].hasPassword, true);
    const retained = await saveFirebirdConnection(admin.headers, { ...item, shareUserIds: [bob.userId, alice.userId] });
    assert.equal((await getFirebirdExplorer(alice.headers)).connections[0].hasPassword, true);
    assert.equal((await getFirebirdExplorer(bob.headers)).connections[0].hasPassword, false);
    const revoked = await saveFirebirdConnection(admin.headers, { ...retained, shareUserIds: [bob.userId] });
    assert.equal(ownCredential(), undefined);
    assert.equal((await getFirebirdExplorer(alice.headers)).connections.length, 0);
    await assert.rejects(saveFirebirdCredentials(alice.headers, item.id, revoked.revision,
      { username: 'ALICE', password: privateSecret }), { code: 'NOT_FOUND' });
    await saveFirebirdCredentials(bob.headers, item.id, revoked.revision, { username: 'BOB', password: privateSecret });
    const moved = await saveFirebirdConnection(admin.headers, { ...revoked, database: 'OUTRO_ALIAS', shareUserIds: [alice.userId, bob.userId] });
    for (const viewer of [admin, alice, bob]) {
      const updated = (await getFirebirdExplorer(viewer.headers)).connections[0];
      assert.equal(updated.hasPassword, false);
      assert.equal(updated.username, '');
    }
    await assert.rejects(saveFirebirdCredentials(bob.headers, item.id, revoked.revision,
      { username: 'BOB', password: privateSecret }), { code: 'CONFLICT' });
    await removeFirebirdConnection(admin.headers, item.id, moved.revision);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM console_firebird_grant').get()?.n, 0);
    assert.equal(db.prepare('SELECT COUNT(*) n FROM console_firebird_credential').get()?.n, 0);
  });

  await t.test('testar o cadastro aceita rascunho sem nome e usa só os campos de conexão, sem persistir', async () => {
    const before = await getFirebirdExplorer(alice.headers);
    const credentials = { username: 'ALICE', password: randomUUID() };
    const draft = { ...defaults, name: '', credentials, role: 'LEITOR', port: 3088, database: 'RELATORIOS' };
    let attempts = 0;
    const probe = async (options: FirebirdProbeOptions) => {
      attempts++;
      assert.ok(options.password === credentials.password);
      const { password: _password, ...target } = options;
      assert.deepEqual(target, { host: 'fb.example.test', port: 3088, database: 'RELATORIOS',
        role: 'LEITOR', username: 'ALICE', charset: 'WIN1252', libraryPath: null });
    };
    await assert.rejects(testFirebirdDraft(new Headers(), draft, probe), { code: 'UNAUTHENTICATED' });
    await assert.rejects(testFirebirdDraft(alice.headers, { ...draft, scope: 'shared' }, probe), { code: 'FORBIDDEN' });
    for (const invalid of [{ host: '' }, { port: 0 }, { port: 65536 }, { database: 'relativo/teste' },
      { charset: 'UTF-8' }, { clientKey: 'C:/pasta/exemplo.dll' }, { revision: 1 }, { credentials: undefined }]) {
      await assert.rejects(testFirebirdDraft(alice.headers, { ...draft, ...invalid }, probe), { code: 'VALIDATION' });
    }
    assert.equal(attempts, 0);
    assert.equal(await testFirebirdDraft(alice.headers, draft, probe), null);
    assert.equal(attempts, 1);
    await assert.rejects(saveFirebirdConnection(alice.headers, draft), { code: 'VALIDATION' });
    assert.deepEqual(await getFirebirdExplorer(alice.headers), before);
  });

  await t.test('teste na edição respeita remoção, destino da senha salva, gestão, revisão e nova senha temporária', async () => {
    const saved = { username: 'ADMIN_FB', password: randomUUID() };
    const record = await saveFirebirdConnection(admin.headers, {
      ...defaults, scope: 'shared', shareUserIds: [alice.userId], credentials: saved,
    });
    const clientKey = randomUUID();
    const library = join(dir.path, 'cliente-teste.dll');
    db.prepare('INSERT INTO console_firebird_client(key,name,path) VALUES(?,?,?)').run(clientKey, 'Cliente de teste', library);
    const cipher = () => db.prepare('SELECT password_ciphertext FROM console_firebird_credential WHERE connection_id=? AND user_id=?')
      .get(record.id, admin.userId)?.password_ciphertext;
    const original = cipher();
    const credentials = { username: saved.username, password: '' };
    const draft = { ...record, role: 'CONFERENCIA', charset: 'utf8', credentials };
    const unexpected = async () => assert.fail('Não deve tentar o login.');
    await assert.rejects(testFirebirdDraft(alice.headers, { ...draft, scope: 'personal', shareUserIds: [] }, unexpected), { code: 'FORBIDDEN' });
    await assert.rejects(testFirebirdDraft(bob.headers, { ...draft, scope: 'personal', shareUserIds: [] }, unexpected), { code: 'NOT_FOUND' });
    await assert.rejects(testFirebirdDraft(admin.headers, { ...draft, revision: record.revision + 1 }, unexpected), { code: 'CONFLICT' });
    for (const change of [{ host: 'outro.example.test' }, { port: 3088 }, { database: 'OUTRO' }, { clientKey },
      { credentials: { ...credentials, username: 'OUTRO' } }, { credentials: { ...credentials, clearPassword: true } }]) {
      await assert.rejects(testFirebirdDraft(admin.headers, { ...draft, ...change }, unexpected), { code: 'VALIDATION' });
    }
    const temporary = { username: 'OUTRO', password: randomUUID() };
    const other = { ...draft, clientKey, host: 'outro.example.test', credentials: temporary };
    assert.equal(await testFirebirdDraft(admin.headers, other, async options => {
      assert.ok(options.password === temporary.password);
      assert.equal(options.username, temporary.username);
      assert.equal(options.libraryPath, library);
      assert.equal(options.host, other.host);
    }), null);
    assert.equal(await testFirebirdDraft(admin.headers, draft, async options => {
      assert.ok(options.password === saved.password);
      assert.equal(options.username, saved.username);
      assert.equal(options.role, 'CONFERENCIA');
      assert.equal(options.charset, 'UTF8');
    }), null);
    assert.ok(original && cipher() === original);
    assert.deepEqual((await getFirebirdExplorer(admin.headers)).connections.find(r => r.id === record.id), record);
    await assert.rejects(testFirebirdDraft(admin.headers, other, async () => {
      db.prepare('UPDATE console_firebird_client SET path=? WHERE key=?').run(join(dir.path, 'cliente-alterado.dll'), clientKey);
    }), { code: 'CONFLICT' });
    await assert.rejects(testFirebirdDraft(admin.headers, draft, async () => {
      await saveFirebirdConnection(admin.headers, { ...record, name: 'Outro nome' });
    }), { code: 'CONFLICT' });
    await removeFirebirdConnection(admin.headers, record.id, record.revision + 1);
  });

  await t.test('o teste usa a biblioteca do registro e só as credenciais do usuário que o solicitou', async () => {
    const clientKey = randomUUID();
    const library = join(dir.path, 'fbclient.dll');
    db.prepare('INSERT INTO console_firebird_client(key,name,path) VALUES(?,?,?)').run(clientKey, 'Cliente selecionado', library);
    const ownerPassword = randomUUID(), savedPassword = randomUUID(), oncePassword = randomUUID();
    const item = await saveFirebirdConnection(admin.headers, { ...defaults, clientKey, scope: 'shared', shareUserIds: [alice.userId],
      credentials: { username: 'ADMIN_FB', password: ownerPassword } });
    const calls: FirebirdProbeOptions[] = [];
    const probe = async (options: FirebirdProbeOptions) => { calls.push(options); };
    const testAlice = (credentials?: { username: string; password: string }) =>
      testFirebirdConnection(alice.headers, item.id, item.revision, credentials, probe);
    await assert.rejects(testAlice(), { code: 'VALIDATION' });
    await assert.rejects(testAlice({ username: ' ', password: oncePassword }), { code: 'VALIDATION' });
    await assert.rejects(testFirebirdConnection(bob.headers, item.id, item.revision, undefined, probe), { code: 'NOT_FOUND' });
    await assert.rejects(testFirebirdConnection(admin.headers, item.id, item.revision + 1, undefined, probe), { code: 'CONFLICT' });
    await assert.rejects(testFirebirdConnection(new Headers(), item.id, item.revision, undefined, probe), { code: 'UNAUTHENTICATED' });
    assert.equal(calls.length, 0);
    const target = { host: item.host, port: item.port, database: item.database, role: item.role, charset: item.charset, libraryPath: library };
    assert.equal(await testAlice({ username: 'TEMP', password: oncePassword }), null);
    assert.deepEqual(calls.pop(), { ...target, username: 'TEMP', password: oncePassword });
    assert.equal((await getFirebirdExplorer(alice.headers)).connections[0].hasPassword, false);
    await saveFirebirdCredentials(alice.headers, item.id, item.revision, { username: 'ALICE', password: savedPassword });
    await testAlice({ username: 'TEMP', password: oncePassword });
    assert.deepEqual(calls.pop(), { ...target, username: 'TEMP', password: oncePassword });
    await testAlice();
    assert.deepEqual(calls.pop(), { ...target, username: 'ALICE', password: savedPassword });
    await testFirebirdConnection(admin.headers, item.id, item.revision, undefined, probe);
    assert.deepEqual(calls.pop(), { ...target, username: 'ADMIN_FB', password: ownerPassword });
    await assert.rejects(testFirebirdConnection(alice.headers, item.id, item.revision, undefined, async () => {
      await saveFirebirdConnection(admin.headers, { ...item, shareUserIds: [] });
    }), { code: 'NOT_FOUND' });
    await removeFirebirdConnection(admin.headers, item.id, item.revision + 1);
    const personal = await saveFirebirdConnection(alice.headers, { ...defaults, credentials: { username: 'ALICE', password: savedPassword } });
    await testFirebirdConnection(alice.headers, personal.id, personal.revision, undefined, probe);
    assert.deepEqual(calls.pop(), { ...target, libraryPath: null, username: 'ALICE', password: savedPassword });
    db.prepare('UPDATE console_firebird_credential SET password_ciphertext=? WHERE connection_id=? AND user_id=?')
      .run('envelope-invalido', personal.id, alice.userId);
    await assert.rejects(testFirebirdConnection(alice.headers, personal.id, personal.revision, undefined, probe),
      { code: 'VALIDATION', message: 'Não foi possível ler a senha salva. Atualize a senha em Minhas credenciais.' });
    assert.equal(calls.length, 0);
    await removeFirebirdConnection(alice.headers, personal.id, personal.revision);
  });

  await t.test('revalida a sessão, a revisão e o compartilhamento do resultado sem pedir credenciais Firebird', async () => {
    const shared = await saveFirebirdConnection(admin.headers, { ...defaults, scope: 'shared', shareUserIds: [alice.userId] });
    const check = (viewer: Headers, revision: number) => checkFirebirdResultAccess(viewer, shared.id, revision);
    assert.equal(await check(alice.headers, shared.revision), null);
    await assert.rejects(check(bob.headers, shared.revision), { code: 'NOT_FOUND' });
    await assert.rejects(check(new Headers(), shared.revision), { code: 'UNAUTHENTICATED' });

    const changed = await saveFirebirdConnection(admin.headers, { ...shared, name: 'Cadastro atualizado' });
    await assert.rejects(check(alice.headers, shared.revision), { code: 'CONFLICT' });
    assert.equal(await check(alice.headers, changed.revision), null);
    const revoked = await saveFirebirdConnection(admin.headers, { ...changed, shareUserIds: [] });
    await assert.rejects(check(alice.headers, changed.revision), { code: 'NOT_FOUND' });
    await assert.rejects(check(alice.headers, revoked.revision), { code: 'NOT_FOUND' });
    await removeFirebirdConnection(admin.headers, shared.id, revoked.revision);
  });

  await t.test('a autorização do commit detecta revisão alterada e compartilhamento revogado', async () => {
    const item = await saveFirebirdConnection(admin.headers, { ...defaults, scope: 'shared', shareUserIds:[alice.userId] });
    const temporary = { username:'ALICE', password:randomUUID() };
    let blocked = 0;
    for (const code of ['CONFLICT', 'NOT_FOUND']) {
      const current = (await getFirebirdExplorer(admin.headers)).connections.find(c => c.id === item.id)!;
      await assert.rejects(withFirebirdAccess(alice.headers, item.id, current.revision, temporary, async (options, authorizeCommit) => {
        assert.equal(options.username, temporary.username);
        await saveFirebirdConnection(admin.headers, { ...current, name:'Revisão ' + code, shareUserIds:code === 'CONFLICT' ? [alice.userId] : [] });
        assert.throws(authorizeCommit, { code });
        blocked++;
      }), { code });
    }
    assert.equal(blocked, 2);
    await removeFirebirdConnection(admin.headers, item.id, item.revision + 2);
  });

  await t.test('exige sessão e cumpre a política de MFA nas consultas e alterações', async () => {
    const item = await saveFirebirdConnection(bob.headers, defaults);
    await assert.rejects(getFirebirdExplorer(new Headers()), { code: 'UNAUTHENTICATED' });
    let blocked = false;
    await assert.rejects(withFirebirdAccess(bob.headers, item.id, item.revision, { username:'BOB', password }, async (_, authorizeCommit) => {
      db.exec('UPDATE console_mfa_policy SET required=1 WHERE id=1');
      assert.throws(authorizeCommit, { code:'MFA_REQUIRED' });
      blocked = true;
    }), { code:'MFA_REQUIRED' });
    assert.ok(blocked);
    for (const operation of [() => getFirebirdExplorer(bob.headers), () => saveFirebirdConnection(bob.headers, defaults),
      () => checkFirebirdResultAccess(bob.headers, item.id, item.revision),
      () => mutateFirebirdTable(bob.headers, item.id, item.revision, 'CLIENTES', { op:'clear' }, 'CLIENTES'),
      () => removeFirebirdConnection(bob.headers, item.id, item.revision),
      () => testFirebirdConnection(bob.headers, item.id, item.revision, undefined, async () => { assert.fail('MFA pendente'); }),
      () => testFirebirdDraft(bob.headers, defaults, async () => { assert.fail('MFA pendente'); }),
      () => saveFirebirdCredentials(bob.headers, item.id, item.revision, { username: 'BOB', password })]) {
      await assert.rejects(operation, { code: 'MFA_REQUIRED' });
    }
  });
});
