import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const stage = path.resolve(path.dirname(script), '../..');
const isolated = { cwd: stage, execArgv: [], silent: true, windowsHide: true };

function requireFixture(options) {
  const dir = path.dirname(options.libraryPath);
  assert.ok(options.host === '127.0.0.1' && Number.isInteger(options.port) && options.port > 0 && options.port <= 65535);
  assert.ok(options.database === 'console_probe' || options.database === 'console_lab');
  assert.ok(path.dirname(dir) === path.join(stage, '.test-data') && path.basename(dir).startsWith('fb3-fixture-'));
  assert.ok(path.basename(options.libraryPath) === 'fbclient.dll');
}

// A DLL da instalação descartável precisa ser liberada antes de remover a pasta no Windows.
// A sessão observada fica em um filho, sem parâmetros de login na linha de comando.
async function holdReadOnly(options) {
  requireFixture(options);
  const { createNativeClient } = createRequire(import.meta.url)('node-firebird-driver-native');
  const client = createNativeClient(options.libraryPath);
  try {
    const attachment = await client.connect('inet://127.0.0.1:' + options.port + '/' + options.database, {
      username: options.username, password: options.password, role: options.role,
    });
    try {
      let inspectIdle = false;
      const tx = await attachment.startTransaction({ accessMode: 'READ_ONLY', isolation: 'SNAPSHOT', waitMode: 'NO_WAIT' });
      try {
        await attachment.executeSingleton(tx, 'SELECT 1 FROM RDB$DATABASE');
        const release = Promise.race([once(process, 'message'), once(process, 'disconnect')]);
        process.send('ready');
        const [command] = await release;
        inspectIdle = command === 'rollback';
      } finally { await tx.rollback(); }
      if (inspectIdle && process.connected) {
        const detach = Promise.race([once(process, 'message'), once(process, 'disconnect')]);
        process.send('idle');
        await detach;
      }
    } finally { await attachment.disconnect(); }
  } finally { await client.dispose(); }
}

if (process.argv[2] === '--hold-read-only' && process.send) {
  try {
    const [options] = await once(process, 'message');
    await holdReadOnly(options);
  } catch {
    // Mensagens nativas podem conter nomes, caminhos e credenciais.
    process.exitCode = 1;
  } finally {
    if (process.connected) process.disconnect();
  }
}

async function whileReading(options, check, checkIdle) {
  const holder = fork(script, ['--hold-read-only'], isolated);
  const exit = once(holder, 'exit');
  const deadline = setTimeout(() => holder.kill(), 140_000);
  const signal = name => Promise.race([once(holder, 'message').then(([value]) => value === name), exit.then(() => false)]);
  try {
    const ready = signal('ready');
    holder.send(options);
    assert.ok(await ready, 'A sessão de leitura não iniciou.');
    await check();
    const idle = signal('idle');
    holder.send('rollback');
    assert.ok(await idle, 'A sessão não confirmou o fim da transação.');
    await checkIdle();
  } finally {
    if (holder.connected) holder.send('release');
    try {
      const [code] = await exit;
      assert.equal(code, 0, 'Falha na sessão de leitura do monitor.');
    } finally { clearTimeout(deadline); }
  }
}

async function collect(options, denied = false) {
  requireFixture(options);
  const worker = fork(path.join(stage, 'scripts/firebird-probe.cjs'), [], isolated);
  const exit = once(worker, 'exit');
  const deadline = setTimeout(() => worker.kill(), 25_000);
  const messages = [];
  worker.on('message', message => messages.push(message));
  const start = Date.now();
  try {
    worker.send({ ...options, request: { mode: 'monitor' } });
    const [code] = await exit;
    if (denied) {
      assert.equal(code, 11, 'A autenticação inválida deve ser recusada.');
      assert.equal(messages.length, 0, 'Falha de acesso não pode retornar contadores.');
      return;
    }
    assert.equal(code, 0, 'A coleta com perfil restrito falhou.');
    assert.equal(messages.length, 1);
    const [result] = messages;
    assert.ok(result && Object.keys(result).sort().join(',') === 'attachments,collectedAt,transactions',
      'O monitor deve publicar apenas as duas contagens e a data da coleta.');
    const instant = Date.parse(result.collectedAt);
    assert.ok(instant >= start && instant <= Date.now() && new Date(instant).toISOString() === result.collectedAt);
    assert.ok(Number.isSafeInteger(result.attachments) && Number.isSafeInteger(result.transactions));
    return result;
  } finally { clearTimeout(deadline); }
}

export async function checkNativeMonitor(options, secondDatabase, observer) {
  requireFixture(options);
  assert.ok(options.database === 'console_probe' && secondDatabase === 'console_lab');
  assert.ok(options.username !== observer.username && !observer.role);
  const differentUser = { ...options, ...observer };
  const differentDatabase = { ...options, database: secondDatabase };
  async function check(profile, expectedAttachments, expectedTransactions = expectedAttachments) {
    const { attachments, transactions, collectedAt } = await collect(profile);
    assert.equal(attachments, expectedAttachments, 'Quantidade inesperada de conexões visíveis.');
    assert.equal(transactions, expectedTransactions, 'Quantidade inesperada de transações visíveis.');
    return Date.parse(collectedAt);
  }

  const baseline = await check(options, 0);
  await check(differentUser, 0);
  await check(differentDatabase, 0);
  let last = baseline;
  await whileReading(options, async () => {
    last = await check(options, 1);
    assert.ok(last > baseline, 'A atualização deve trazer uma nova data de coleta.');
    await check(differentUser, 0);
    await check(differentDatabase, 0);
    assert.ok(await check(options, 1) > last);
  }, async () => {
    // Uma conexão sem transação distingue as duas métricas.
    last = await check(options, 1, 0);
  });
  assert.ok(await check(options, 0) > last);
  await collect({ ...options, password: randomBytes(24).toString('hex') }, true);
  console.log('Monitor validado com transação de leitura, isolamento por conta e banco, atualização e recusa de acesso.');
}
