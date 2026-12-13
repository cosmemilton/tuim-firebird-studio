import { fork } from 'node:child_process';
import path from 'node:path';
import { AppError, type ErrorCode } from '@/lib/action-result';

export interface FirebirdProbeOptions {
  host: string;
  port: number;
  database: string;
  role: string;
  charset: string;
  libraryPath: string | null;
  username: string;
  password: string;
}

// Native exceptions can contain server paths and user data. Workers report errors by category.
const failures: Record<number, string> = {
  31: 'A estrutura, os dados ou as dependências mudaram. A operação foi cancelada. Atualize e revise novamente.',
  10: 'Não foi possível carregar o cliente Firebird. Confira a biblioteca selecionada e a arquitetura do console.',
  11: 'O Firebird recusou a autenticação. Confira o usuário e a senha Firebird.',
  12: 'Não foi possível alcançar o servidor Firebird. Confira o servidor, a porta e a rede.',
  13: 'O Firebird não conseguiu abrir o banco. Confira o caminho ou alias e as permissões do usuário.',
  14: 'O Firebird recusou o charset informado. Confira o Charset do registro.',
  15: 'O Firebird não conseguiu concluir o teste. Confira os parâmetros de conexão.',
  16: 'O usuário Firebird não tem permissão para ler este objeto.',
  17: 'O objeto ou uma das colunas selecionadas já não está disponível. Atualize o catálogo.',
  18: 'O Firebird não conseguiu ler os metadados ou os valores solicitados.',
  19: 'O resultado excede o limite de leitura. Reduza o número de objetos, colunas ou linhas.',
  20: 'Esta alteração não é válida para a estrutura atual da tabela. Atualize o catálogo e confira os campos.',
  21: 'A linha mudou, foi removida ou está em uso. Atualize os dados e confira a versão atual.',
  22: 'O usuário Firebird não tem permissão para essa alteração.',
  23: 'A alteração viola uma restrição ou dependência. Confira chaves, valores obrigatórios e objetos relacionados.',
  24: 'O Firebird recusou a alteração. Confira os tipos, os valores e as dependências do objeto.',
  25: 'O resultado da confirmação é incerto. Atualize os dados e verifique o banco antes de repetir a operação.',
  26: 'A alteração não foi autorizada a tempo. Reabra a conexão antes de continuar.',
  27: 'Para alterar objetos com nomes não ASCII, use uma conexão com charset UTF8.',
  28: 'A edição exige chave primária e uma linha completa com valores representáveis sem truncamento.',
  29: 'Não foi possível consultar o monitor. Confira o acesso do usuário às tabelas MON$ e a compatibilidade da versão do Firebird.',
  30: 'A exportação de scripts exige uma tabela em um banco de dialeto SQL 3. Use CSV para exportar a amostra.',
};

const timeoutMs = 12_000;
const mutationErrors: Record<number, ErrorCode> = {
  31: 'VALIDATION',
  20: 'VALIDATION', 21: 'STALE_ROW', 22: 'FIREBIRD_DENIED', 23: 'VALIDATION', 24: 'VALIDATION',
  25: 'CONNECTION_FAILED', 26: 'FORBIDDEN', 27: 'VALIDATION', 28: 'VALIDATION',
};
let activeProbes = 0;

export function workerEnvironment(libraryPath: string | null) {
  const env: NodeJS.ProcessEnv = { NODE_ENV: process.env.NODE_ENV };
  // Pass the loader and locale settings required by fbclient, keeping the console's secrets out of the child.
  for (const [name, value] of Object.entries(process.env)) {
    if (/^(PATH|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|TMPDIR|HOME|USERPROFILE|LANG|LC_\w+|FIREBIRD|FIREBIRD_MSG|FIREBIRD_TMP|FIREBIRD_LOCK|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH)$/i.test(name)) {
      env[name] = value;
    }
  }
  if (process.platform === 'win32' && libraryPath) {
    const pathKey = Object.keys(env).find(name => name.toLowerCase() === 'path') ?? 'PATH';
    env[pathKey] = [path.dirname(libraryPath), env[pathKey]].filter(Boolean).join(path.delimiter);
  }
  return env;
}

export async function runFirebirdWorker<T>(options: FirebirdProbeOptions, request?: object, authorizeCommit?: () => void | Promise<void>): Promise<T> {
  const mutation = request != null && 'mode' in request && request.mode === 'mutation';
  if (mutation && !authorizeCommit) throw new AppError('FORBIDDEN', failures[26]);
  if (activeProbes >= 4) throw new AppError('RATE_LIMITED', 'Há operações Firebird em andamento. Tente novamente em instantes.');
  activeProbes++;
  try {
    return await new Promise<T>((resolve, reject) => {
      const child = fork(path.join(process.cwd(), 'scripts', 'firebird-probe.cjs'), {
        env: workerEnvironment(options.libraryPath), execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      });
      let value: T | undefined;
      let decisionSent = false;
      let authorized = false;
      let denied: AppError | undefined;
      const unknownCommit = () => new AppError('CONNECTION_FAILED', failures[25]);
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        if (mutation) return reject(denied ?? (authorized ? unknownCommit() : new AppError('CONNECTION_FAILED', failures[26])));
        if (request && 'mode' in request && request.mode === 'monitor') {
          return reject(new AppError('CONNECTION_FAILED', 'A coleta do monitor excedeu 25 segundos. Tente atualizar novamente.'));
        }
        reject(new AppError('CONNECTION_FAILED', request ? 'A leitura excedeu 25 segundos. Tente uma consulta menor.' : 'O teste de conexão excedeu 12 segundos. Confira a disponibilidade do servidor Firebird.'));
      }, request ? 25_000 : timeoutMs);
      const failWorker = () => {
        clearTimeout(timer);
        child.kill('SIGKILL');
        if (mutation && authorized) return reject(unknownCommit());
        reject(new AppError('CONNECTION_FAILED', 'Não foi possível executar o teste. Verifique a instalação do console.'));
      };
      child.on('message', async result => {
        if (!mutation) { value = result as T; return; }
        if (!decisionSent && result === 'commit-ready' && authorizeCommit) {
          decisionSent = true;
          try {
            // Last check of the current session, sharing grant and revision, immediately before COMMIT.
            await authorizeCommit();
            authorized = true;
          } catch (error) {
            denied = error instanceof AppError ? error : new AppError('FORBIDDEN', failures[26]);
          }
          if (!child.connected || child.killed) return;
          try {
            child.send(authorized ? 'commit' : 'rollback', error => { if (error) failWorker(); });
          } catch { failWorker(); }
        } else if (authorized && typeof result === 'object' && result && 'affected' in result &&
          typeof result.affected === 'number' && Number.isSafeInteger(result.affected) && result.affected >= 0) {
          value = result as T;
        }
      });
      child.once('error', failWorker);
      child.once('close', code => {
        clearTimeout(timer);
        if (denied) reject(denied);
        else if (code === 0 && (!request || value !== undefined)) resolve(value as T);
        else if (mutation && authorized && ![21, 22, 23, 24].includes(code ?? 0)) reject(unknownCommit());
        else if (mutation && code != null && mutationErrors[code]) {
          reject(new AppError(mutationErrors[code], failures[code]));
        }
        else reject(new AppError('CONNECTION_FAILED', failures[code ?? 15] ?? failures[15]));
      });
      child.send({ ...options, request }, error => { if (error) failWorker(); });
    });
  } finally {
    activeProbes--;
  }
}

export function probeFirebirdConnection(options: FirebirdProbeOptions): Promise<void> {
  return runFirebirdWorker<void>(options);
}
