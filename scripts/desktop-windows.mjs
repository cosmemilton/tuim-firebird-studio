import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Resolve the installation before switching to the prebuilt application.
// Never bootstrap a second installation or silently select the demo catalog.
export function usePersonalInstallation() {
  const bind = process.env.FIREBIRD_CONSOLE_BIND_ADDRESS;
  const url = process.env.FIREBIRD_CONSOLE_URL;
  if ((bind && bind !== '127.0.0.1') || (url && !['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname))) {
    return 'Para uma instalação em rede, abra o console pelo navegador.';
  }
  const build = fileURLToPath(new URL('../', import.meta.url));
  if (!existsSync(path.join(build, '.next', 'BUILD_ID'))) return 'Execute npm run build antes de abrir a janela pessoal.';
  const data = path.resolve(process.env.FIREBIRD_CONSOLE_DATA_DIR || 'data');
  if (!/^[A-Za-z]:\\/.test(data) || !existsSync(path.join(data, 'console.sqlite')) || !existsSync(path.join(data, 'installation.key'))) {
    return 'Abra a janela na pasta da instalação pessoal já configurada, com o mesmo diretório de dados.';
  }
  process.env.FIREBIRD_CONSOLE_DATA_DIR = data;
  process.chdir(build);
}

export async function prepareWindowsPicker() {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw new Error('Requer Windows x64.');
  const compiler = path.join(process.env.SystemRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const source = fileURLToPath(new URL('./windows/LocalDatabases.cs', import.meta.url));
  const dir = mkdtempSync(path.join(tmpdir(), 'firebird-desktop-'));
  const exe = path.join(dir, 'LocalDatabases.exe');
  const dispose = () => rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
  function provider(command) {
    return new Promise(resolve => {
      const child = execFile(exe, [], { cwd: dir, windowsHide: true, timeout: 10000, maxBuffer: 2097152 },
        (error, stdout) => {
          if (!error) {
            try { return resolve(JSON.parse(stdout)); } catch { /* no raw diagnostics in the page */ }
          }
          resolve({ error: 'unavailable' });
        });
      child.stdin.on('error', () => {});
      child.stdin.end(JSON.stringify(command), 'utf8');
    });
  }
  try {
    execFileSync(compiler, ['/nologo', '/codepage:65001', '/target:exe', '/platform:x64', '/optimize+', '/r:System.Web.Extensions.dll',
      '/out:' + exe, source], { cwd: dir, windowsHide: true, stdio: 'ignore', timeout: 30000 });
    const check = await provider({ op: 'check', parts: [] });
    if (!Array.isArray(check.entries)) throw new Error('A sessão do Windows não é local ou não tem suporte.');
    return { provider, dispose };
  } catch (error) {
    dispose();
    throw error;
  }
}
