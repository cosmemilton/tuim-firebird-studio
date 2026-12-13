import { fork, spawnSync } from 'node:child_process';
import { accessSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

// The server runs in this child, so both a normal teardown and loss of the
// Playwright parent release the standalone directory on Windows.
if (process.send && process.argv[2] === '--serve') {
  process.once('disconnect', () => process.exit(0));
  if (process.argv[4] === 'google') {
    const { useGoogleTestTransport } = await import('../e2e/support/google-transport.mjs');
    await useGoogleTestTransport();
  }
  await import(pathToFileURL(process.argv[3]).href);
}

async function checkPort(port) {
  const probe = createServer();
  await new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen({ host: '127.0.0.1', port, exclusive: true }, () => probe.close(resolve));
  });
}

export default async function startTestServers(config) {
  const stops = [];
  const teardown = async () => { await Promise.all(stops.map(stop => stop())); };
  try {
    for (const project of config.projects) {
      stops.push(await startTestServer(new URL(project.use.baseURL), project.name));
    }
    return teardown;
  } catch (error) {
    await teardown();
    throw error;
  }
}

async function startTestServer(origin, projectName) {
  const port = Number(origin.port);
  const standalone = path.resolve(process.env.E2E_STANDALONE_DIR || '.next/standalone', 'server.js');
  accessSync(standalone);
  await checkPort(port);

  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!password) throw new Error('Credencial de teste ausente.');
  const base = path.resolve('.test-data');
  mkdirSync(base, { recursive: true });
  const testRoot = realpathSync(base);
  const fixtureDir = mkdtempSync(path.join(testRoot, 'e2e-'));
  const discardFixture = () => {
    const target = realpathSync(fixtureDir);
    if (target !== fixtureDir || path.dirname(target) !== testRoot || !path.basename(target).startsWith('e2e-')) {
      throw new Error('Diretório da base de teste fora do local esperado.');
    }
    rmSync(target, { recursive: true, maxRetries: 4, retryDelay: 100 });
  };
  const env = {
    ...process.env,
    PORT: String(port),
    HOSTNAME: '127.0.0.1',
    FIREBIRD_CONSOLE_URL: origin.origin,
    FIREBIRD_CONSOLE_DATA_DIR: fixtureDir,
  };
  delete env.E2E_ADMIN_PASSWORD;
  let child;
  try {
    if (projectName === 'explorador') {
      // The access project starts without bancos to exercise first-time setup.
      const folder = path.join(fixtureDir, 'bancos', 'Homologacao');
      mkdirSync(folder, { recursive: true });
      writeFileSync(path.join(folder, 'comercial.fdb'), '');
      writeFileSync(path.join(folder, 'privado.txt'), '');
    }
    const setup = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/setup.ts', '--password-stdin'], {
      input: password + '\n', env, encoding: 'utf8', windowsHide: true, timeout: 30_000,
    });
    if (setup.error) throw setup.error;
    if (setup.status !== 0) throw new Error(setup.stderr || 'Falha ao preparar conta de teste.');
    // Reproduce installations configured by older releases. The only database
    // touched here is the newly created Playwright fixture, before server start.
    if (projectName === 'mfa' && env.E2E_MFA_LEGACY === '1') {
      const { DatabaseSync } = await import('node:sqlite');
      const fixture = new DatabaseSync(path.join(fixtureDir, 'console.sqlite'));
      try {
        if (fixture.prepare('UPDATE console_mfa_policy SET required=1 WHERE id=1').run().changes !== 1)
          throw new Error('A instalação de teste não foi inicializada.');
      } finally { fixture.close(); }
    }
    if ((projectName === 'catalogo' || projectName === 'catalogo-revogacao') && env.E2E_FB_SECOND_DB) {
      const seeded = spawnSync(process.execPath, ['--import','tsx','e2e/support/seed-workspace.ts'], {
        env: { ...env, E2E_ADMIN_PASSWORD: password }, encoding:'utf8', windowsHide:true, timeout:30_000
      });
      if (seeded.status !== 0) throw new Error(seeded.stderr || 'Falha ao preparar o workspace de teste.');
    }
    child = fork(fileURLToPath(import.meta.url), ['--serve', standalone, projectName], {
      env, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'], windowsHide: true,
    });
  } catch (error) {
    discardFixture();
    throw error;
  }
  const exited = new Promise(resolve => {
    child.once('error', error => resolve(error));
    child.once('exit', (code, signal) => resolve(new Error(`Servidor de teste encerrado (${signal ?? code}).`)));
  });
  const stop = () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  };
  process.once('exit', stop);
  const teardown = async () => {
    process.off('exit', stop);
    stop();
    await exited;
    discardFixture();
  };

  const deadline = Date.now() + 90_000;
  try {
    while (Date.now() < deadline) {
      const outcome = await Promise.race([
        exited,
        fetch(new URL('/login', origin), { signal: AbortSignal.timeout(1_000), redirect: 'manual' })
          .then(async response => {
            await response.body?.cancel();
            return response.ok;
          })
          .catch(() => false),
      ]);
      if (outcome instanceof Error) throw outcome;
      if (outcome) return teardown;
      await delay(200);
    }
    throw new Error('Tempo esgotado ao iniciar o servidor de teste.');
  } catch (error) {
    await teardown();
    throw error;
  }
}
