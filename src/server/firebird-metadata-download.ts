import { fork } from 'node:child_process';
import path from 'node:path';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { firebirdCategories, type FirebirdMetadata, type FirebirdObjectRef } from '@/lib/firebird-catalog';
import { collectMetadata, metadataScriptParts, metadataKey } from '@/lib/metadata-script';
import { checkFirebirdResultAccess, withFirebirdAccess } from './firebird-connections';
import { runFirebirdWorker, workerEnvironment, type FirebirdProbeOptions } from './firebird-probe';

const maxRequestBytes = 4 * 1024 * 1024;
const count = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const identifier = z.string().min(1).max(126).refine(value => value.isWellFormed() && !value.includes('\0') && Array.from(value).length <= 63);
const kind = z.enum(Object.keys(firebirdCategories) as [FirebirdObjectRef['kind'], ...FirebirdObjectRef['kind'][]]);
const requestSchema = z.object({
  id: z.string().uuid(),
  revision: z.number().int().nonnegative(),
  ownerId: z.string().min(1).max(255),
  selection: z.array(z.object({ kind, name: identifier }).strict()).min(1).max(5000),
  tables: z.array(identifier).min(1).max(5000),
  first: count,
  commitEvery: count,
  settings: z.object({ dependencies:z.boolean(), related:z.boolean(), headings:z.boolean(), commit:z.boolean() }).strict(),
  temporary: z.object({ username:z.string().min(1).max(255), password:z.string().min(1).max(1024) }).strict().optional(),
}).strict();
let active = 0;

const messages: Record<number,string> = {
  10:'Não foi possível carregar o cliente Firebird.',
  11:'O Firebird recusou a autenticação.',
  12:'Não foi possível alcançar o servidor Firebird.',
  13:'O Firebird não conseguiu abrir o banco.',
  14:'O Firebird recusou o charset da conexão.',
  16:'O usuário Firebird não tem permissão para ler uma das tabelas.',
  17:'Uma tabela selecionada já não está disponível. Atualize o catálogo.',
  27:'Para exportar objetos com nomes não ASCII, use uma conexão com charset UTF8.',
  30:'A exportação de dados SQL exige um banco de dialeto 3.',
  33:'A exportação encontrou um valor incompatível ou grande demais para um único INSERT.',
};
function workerError(code: number | null) {
  return new AppError('CONNECTION_FAILED', messages[code ?? 0] ?? 'Não foi possível concluir a exportação. Descarte um arquivo parcial.');
}

async function parse(request: Request) {
  const origin = request.headers.get('origin');
  const configured = new URL(process.env.FIREBIRD_CONSOLE_URL || 'http://localhost:3000').origin;
  // Referrer-Policy: no-referrer can turn Origin into "null" for native
  // navigation POSTs. Browser-controlled Fetch Metadata still proves same-origin.
  const sameOriginNavigation = origin === 'null' && request.headers.get('sec-fetch-site') === 'same-origin'
    && request.headers.get('sec-fetch-mode') === 'navigate' && new URL(request.url).host === new URL(configured).host;
  if (origin !== configured && !sameOriginNavigation) {
    throw new AppError('FORBIDDEN', 'Abra a exportação no endereço configurado para este console.');
  }
  if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded') || !request.body) {
    throw new AppError('VALIDATION', 'Formato de exportação inválido.');
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal:true });
  let length = 0;
  let body = '';
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > maxRequestBytes) throw new AppError('VALIDATION', 'A lista de objetos é grande demais.');
      body += decoder.decode(next.value, { stream:true });
    }
    body += decoder.decode();
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  const value = new URLSearchParams(body).get('export');
  let input: unknown;
  try { input = JSON.parse(value || ''); }
  catch { throw new AppError('VALIDATION', 'Opções de exportação inválidas.'); }
  const result = requestSchema.safeParse(input);
  if (!result.success) throw new AppError('VALIDATION', 'Selecione tabelas e preencha limites inteiros válidos.');
  const { selection, tables } = result.data;
  const keys = new Set(selection.map(metadataKey));
  if (keys.size !== selection.length || new Set(tables).size !== tables.length ||
      tables.some(name => !keys.has(metadataKey({ kind:'table', name })))) {
    throw new AppError('VALIDATION', 'As tabelas de dados precisam estar entre os metadados selecionados.');
  }
  return result.data;
}

function openWorker(options: FirebirdProbeOptions, tables: string[], first: number, commitEvery: number, signal: AbortSignal) {
  const child = fork(path.join(process.cwd(), 'scripts', 'firebird-catalog-export-stream.cjs'), {
    env: workerEnvironment(options.libraryPath), execArgv: [], stdio:['ignore','pipe','ignore','ipc'],
  });
  const stop = () => { if (child.exitCode == null && !child.killed) child.kill('SIGKILL'); };
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  const ready = new Promise<void>((resolve,reject) => {
    let timer: ReturnType<typeof setTimeout>;
    function reset() {
      clearTimeout(timer);
      timer = setTimeout(() => { reject(workerError(null)); stop(); }, 60_000);
    }
    reset();
    child.on('message', value => {
      if (value === 'checking') reset();
      if (value === 'ready') { clearTimeout(timer); resolve(); }
    });
    child.once('error', () => { clearTimeout(timer); reject(workerError(null)); stop(); });
    child.once('close', code => { clearTimeout(timer); reject(workerError(code)); });
    child.send({ ...options, tables, first, commitEvery }, error => { if (error) { reject(workerError(null)); stop(); } });
  });
  signal.addEventListener('abort', stop, { once:true });
  if (signal.aborted) stop();
  void closed.then(() => signal.removeEventListener('abort', stop));
  return { output: child.stdout!, stop, closed, ready };
}

export async function firebirdMetadataDownload(request: Request) {
  const input = await parse(request);
  const { id, revision, ownerId, temporary, selection, tables, first, commitEvery, settings } = input;
  if (active >= 2) throw new AppError('RATE_LIMITED', 'Já existem exportações em andamento. Tente novamente em instantes.');
  active++;
  let worker: ReturnType<typeof openWorker> | undefined;
  let finished = false;
  const finish = () => {
    if (!finished) { finished = true; active--; }
    worker?.stop();
  };
  const check = () => {
    if (request.signal.aborted) throw new AppError('CONNECTION_FAILED', 'A exportação foi cancelada.');
    return checkFirebirdResultAccess(request.headers, id, revision, ownerId);
  };
  try {
    await check();
    const { parts, activeWorker } = await withFirebirdAccess(request.headers, id, revision, temporary, async options => {
      const items = await collectMetadata(selection, settings, async objects => {
        await check();
        return runFirebirdWorker<FirebirdMetadata[]>(options, { mode:'metadata', objects });
      }, () => {});
      const parts = metadataScriptParts(items, settings);
      await check();
      worker = openWorker(options, parts.sortedTables.filter(name => tables.includes(name)), first, commitEvery, request.signal);
      await worker.ready;
      await check();
      return { parts, activeWorker:worker };
    });
    const encode = new TextEncoder();
    const iterator = activeWorker.output[Symbol.asyncIterator]();
    let firstChunk = true;
    let lastCheck = 0;
    let tail: string[] = [];
    async function nextChunk() {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          iterator.next(),
          new Promise<never>((_, reject) => { timer = setTimeout(() => reject(workerError(null)), 60_000); }),
        ]);
      } finally { clearTimeout(timer); }
    }
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          if (finished) return controller.close();
          if (Date.now() - lastCheck > 1000) { await check(); lastCheck = Date.now(); }
          if (firstChunk) {
            firstChunk = false;
            for (const warning of parts.warnings) parts.intro.push('-- ATENÇÃO — ' + warning);
            const batchNote = commitEvery
              ? '-- COMMIT WORK em lotes: uma falha na importacao pode deixar lotes anteriores gravados.\n' : '';
            return controller.enqueue(encode.encode(parts.intro.join('\n') + '\n' + batchNote + '\n' +
              parts.body.join('\n\n') + '\n\n-- Dados das tabelas selecionadas\n'));
          }
          if (tail.length) { controller.enqueue(encode.encode(tail.shift()!)); if (!tail.length) { finish(); controller.close(); } return; }
          const item = await nextChunk();
          if (!item.done) {
            if (finished) return;
            return controller.enqueue(item.value);
          }
          const code = await activeWorker.closed;
          if (code !== 0) throw workerError(code);
          await check();
          tail = [parts.deferred.length ? '\n-- Restricoes apos a criacao dos objetos\n' + parts.deferred.join('\n\n') + '\n' : '',
            settings.commit ? '\nCOMMIT;\n' : '',
            '\n-- FIM DA EXPORTACAO FIREBIRD CONSOLE\n'].filter(Boolean);
          controller.enqueue(encode.encode(tail.shift()!));
          if (!tail.length) { finish(); controller.close(); }
        } catch {
          finish();
          try { controller.error(new Error('Exportação interrompida. Descarte o arquivo incompleto.')); } catch { /* download canceled */ }
        }
      },
      cancel() { finish(); },
    });
    request.signal.addEventListener('abort', finish, { once:true });
    return new Response(stream, { headers:{
      'Content-Type':'application/sql; charset=utf-8',
      'Content-Disposition':'attachment; filename="metadados-firebird.sql"',
      'Cache-Control':'no-store, no-transform',
      'X-Accel-Buffering':'no',
      'X-Content-Type-Options':'nosniff',
    } });
  } catch (error) { finish(); throw error; }
}

export function metadataDownloadError(error: unknown) {
  const status = error instanceof AppError ?
    ({ FORBIDDEN:403, UNAUTHENTICATED:401, MFA_REQUIRED:403, RATE_LIMITED:429, NOT_FOUND:404, CONFLICT:409,
      VALIDATION:400, CONNECTION_FAILED:502 } as Record<string,number>)[error.code] ?? 500 : 500;
  const message = error instanceof AppError ? error.message : 'Não foi possível iniciar a exportação.';
  return new Response(message, { status, headers:{ 'Content-Type':'text/plain; charset=utf-8', 'Cache-Control':'no-store' } });
}

