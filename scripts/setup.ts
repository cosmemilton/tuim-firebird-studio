import { stdin, stdout } from 'node:process';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import { AppError } from '../src/lib/action-result';
import { bootstrapAdministrator } from '../src/server/bootstrap';

async function readPassword(): Promise<string> {
  if (process.argv.includes('--password-stdin')) {
    if (stdin.isTTY) throw new Error('Use um pipe para --password-stdin.');
    stdin.setEncoding('utf8');
    let input = '';
    for await (const part of stdin) {
      input += part;
      if (input.length > 512) throw new AppError('VALIDATION', 'Senha longa demais.');
    }
    return input.replace(/\r?\n$/, '');
  }
  if (!stdin.isTTY || !stdout.isTTY) {
    throw new AppError('VALIDATION', 'Abra um terminal interativo ou use --password-stdin por um pipe seguro.');
  }
  const silent = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const rl = createInterface({ input: stdin, output: silent, terminal: true, historySize: 0 });
  const abort = new AbortController();
  rl.on('SIGINT', () => abort.abort());
  try {
    stdout.write('Instalação do Tuim Firebird Studio\nConta local: Administrator\nSenha (12 a 128 caracteres): ');
    const first = await rl.question('', { signal: abort.signal });
    stdout.write('\nConfirme a senha: ');
    const second = await rl.question('', { signal: abort.signal });
    if (first !== second) throw new AppError('VALIDATION', 'As senhas informadas são diferentes.');
    return first;
  } finally { rl.close(); stdout.write('\n'); }
}
async function main() {
  const password = await readPassword();
  await bootstrapAdministrator(password);
  stdout.write('Conta Administrator criada. Abra o console para entrar.\n');
}
main().catch((e: unknown) => {
  const message = e instanceof AppError ? e.message
    : e instanceof Error && e.name === 'AbortError' ? 'Instalação cancelada.'
    : 'A instalação não foi concluída. Verifique a pasta de dados e tente novamente.';
  process.stderr.write(message + '\n'); process.exitCode = 1;
});
