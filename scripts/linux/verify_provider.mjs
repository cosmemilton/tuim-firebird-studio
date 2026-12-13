// Run with the packaged Node on Linux. Never enumerate an actual drive or home.
import { createRequire } from 'node:module';
import { mkdtempDisposableSync, mkdirSync, linkSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { provider } = require(path.resolve(process.argv[2]));
const ensure = condition => { if (!condition) throw new Error('Falha no seletor Linux de teste'); };
ensure(process.platform === 'linux' && process.getuid() !== 0);
const test = mkdtempDisposableSync('/tmp/console-picker-');
try {
  const directory = path.join(test.path, 'Pasta São Luís');
  const sample = 'Dados ação.fdb';
  mkdirSync(directory);
  for (const name of [sample, 'legado.gdb', 'arquivo.ib', 'sem-extensão', 'dobro.fdb']) {
    writeFileSync(path.join(directory, name), '', { flag: 'wx' });
  }
  linkSync(path.join(directory, 'dobro.fdb'), path.join(directory, 'cópia.fdb'));
  symlinkSync(sample, path.join(directory, 'atalho.fdb'));
  symlinkSync(directory, path.join(test.path, 'redirecionamento'));
  const parts = ['/', ...test.path.split('/').filter(Boolean)];
  const files = [...parts, path.basename(directory)];
  const names = (await provider({ op: 'list', parts: files })).entries;
  ensure(names.length === 3 && names.every(file => file.kind === 'file'));
  for (const name of [sample, 'legado.gdb', 'arquivo.ib']) {
    ensure(names.some(entry => entry.name === name));
    ensure((await provider({ op: 'pick', parts: [...files, name] })).path === path.join(directory, name));
  }
  for (const name of ['sem-extensão', 'atalho.fdb', 'dobro.fdb', 'cópia.fdb']) {
    ensure((await provider({ op: 'pick', parts: [...files, name] })).error === 'denied');
  }
  for (const name of ['redirecionamento', '..', 'sub/pasta']) {
    const answer = await provider({ op: 'list', parts: [...parts, name] }).catch(() => ({ error: 'denied' }));
    ensure(answer.error === 'denied');
  }
  console.log('OK — pasta descartável, três extensões, caminho UTF-8 exato, links e nomes inválidos.');
} finally {
  test.remove();
}
