import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, copyFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { ADMIN_EMAIL, bootstrapAdministrator } from '../src/server/membership';
import { getContext } from '../src/server/auth';

test('backup online restaura em outra pasta e o Administrator consegue entrar', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'firebird-console-restore-'));
  const source = join(root, 'original'), snapshot = join(root, 'snapshot'), restored = join(root, 'restored');
  const old = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_DATA_DIR = source;
  const { db } = await getContext();
  t.after(() => {
    db.close();
    if (!old) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
    else process.env.FIREBIRD_CONSOLE_DATA_DIR = old;
    rmSync(root, { recursive: true, force: true });
  });
  const password = randomBytes(24).toString('hex');
  await bootstrapAdministrator(password);
  const runBackup = () => spawnSync(process.execPath, ['scripts/backup.mjs', snapshot], { stdio: 'pipe' });
  assert.equal(runBackup().status, 0);
  assert.notEqual(runBackup().status, 0); // An existing copy must never be replaced.
  mkdirSync(restored);
  for (const file of ['console.sqlite', 'installation.key']) copyFileSync(join(snapshot,file),join(restored,file));
  assert.ok(readFileSync(join(source,'installation.key')).equals(readFileSync(join(restored,'installation.key'))));
  const runner = `import authModule from './src/server/auth.ts';const {auth,db}=await authModule.getContext();try { const user=await auth.api.signInEmail({body:{email:process.env.TEST_EMAIL,password:process.env.TEST_PASSWORD}}); if (!user.user.id)process.exitCode=1; } finally{db.close();}`;
  const probe = spawnSync(process.execPath, ['--import','tsx','--input-type=module','-e',runner], {
    stdio:'pipe', env: {...process.env, FIREBIRD_CONSOLE_DATA_DIR:restored, TEST_EMAIL:ADMIN_EMAIL, TEST_PASSWORD:password}
  });
  assert.equal(probe.status, 0, 'O login na instalação restaurada precisa funcionar.');
});
