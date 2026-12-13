import { strict as assert } from 'node:assert';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareWindowsPicker } from '../../scripts/desktop-windows.mjs';

// O teste é iniciado por local-databases.ps1 e não enumera a raiz do disco.
async function exerciseFixture(directory) {
  const relative = path.relative(realpathSync.native(tmpdir()), realpathSync.native(directory));
  assert.match(relative, /^firebird-desktop-test-[a-f\d]{32}\\firebird-desktop-fixture-[a-f\d]{32}$/);
  const parts = directory.split('\\');
  const { provider, dispose } = await prepareWindowsPicker();
  try {
    assert.deepEqual(await provider({ op: 'list', parts }), { entries: [
      { name: 'Pasta á', kind: 'folder' },
      { name: 'Arquivo.GDB', kind: 'file' },
      { name: 'Dados.fdb', kind: 'file' },
      { name: 'Teste.ib', kind: 'file' },
    ] });
    assert.deepEqual(await provider({ op: 'list', parts: [...parts, 'Pasta á'] }),
      { entries: [{ name: 'Base ação.fdb', kind: 'file' }] });
    assert.deepEqual(await provider({ op: 'pick', parts: [...parts, 'Pasta á', 'Base ação.fdb'] }),
      { path: path.join(directory, 'Pasta á', 'Base ação.fdb') });
    assert.deepEqual(await provider({ op: 'pick', parts: [...parts, 'Dados.fdb'] }),
      { path: path.join(directory, 'Dados.fdb') });
    for (const name of ['Atalho', 'Bloqueado', '..']) {
      assert.deepEqual(await provider({ op: 'list', parts: [...parts, name] }), { error: 'denied' });
    }
    assert.deepEqual(await provider({ op: 'pick', parts: [...parts, 'Atalho', 'Fora.fdb'] }), { error: 'denied' });
    assert.deepEqual(await provider({ op: 'list', parts: Array(129).fill('X') }), { error: 'limit' });
    console.log('OK: 9 verificações no processo local via stdin/stdout.');
  } finally {
    dispose();
  }
}

exerciseFixture(process.argv[2]).catch(() => {
  console.error('Falha no provedor de arquivos. Verifique se a sessão é local, sem elevação e fora de AppContainer.');
  process.exitCode = 1;
});
