import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
const server = path.resolve('.next/standalone/server.js');
if (!existsSync(server)) { console.error('Execute npm run build antes de iniciar.'); process.exit(1); }
const child = spawn(process.execPath, [server], {
  stdio: 'inherit',
  env: { ...process.env, HOSTNAME: process.env.FIREBIRD_CONSOLE_BIND_ADDRESS || '127.0.0.1',
    FIREBIRD_CONSOLE_DATA_DIR: path.resolve(process.env.FIREBIRD_CONSOLE_DATA_DIR || 'data') }
});
for (const signal of ['SIGINT','SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('error', () => { console.error('Não foi possível iniciar o console.'); process.exitCode = 1; });
child.on('exit', (code, sig) => { process.exitCode = code ?? (sig ? 1 : 0); });
