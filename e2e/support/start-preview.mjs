import { randomBytes } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'node:net';

export async function startPreview(project, fixture) {
  const port = Number(process.env.E2E_PREVIEW_PORT);
  const accessFile = process.env.E2E_PREVIEW_ACCESS_FILE;
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !accessFile) throw new Error('Configure a porta do preview e o arquivo local de acesso.');
  const probe = createServer();
  probe.listen(port,'127.0.0.1');
  await once(probe, 'listening');
  await new Promise(resolve => probe.close(resolve));
  const base = realpathSync(path.join(project, '.test-data'));
  const data = mkdtempSync(path.join(base, 'preview-'));
  const origin = 'http://localhost:' + port;
  const env = { ...process.env, FIREBIRD_CONSOLE_DATA_DIR:data, FIREBIRD_CONSOLE_URL:origin,
    HOSTNAME:'127.0.0.1', PORT:String(port) };
  const admin = randomBytes(28).toString('base64url');
  const reader = randomBytes(18).toString('base64url');
  let child;
  try {
    const setup = spawnSync(process.execPath,['--import','tsx','scripts/setup.ts','--password-stdin'],{
      input:admin+'\n',env,cwd:project,windowsHide:true,encoding:'utf8',timeout:30000
    });
    if (setup.status !== 0) throw new Error('Não foi possível inicializar o catálogo de preview.');
    const seeded = spawnSync(process.execPath,['--import','tsx','e2e/support/seed-workspace.ts'],{
      env:{...env,...fixture,E2E_ADMIN_PASSWORD:admin,E2E_WORKSPACE_PASSWORD:reader},cwd:project,windowsHide:true,encoding:'utf8',timeout:30000
    });
    if (seeded.status !== 0) throw new Error(seeded.stderr || 'Falha ao preparar as conexões fictícias.');
    child = spawn(process.execPath,[path.join(project,'.next/standalone/server.js')],{env,cwd:project,windowsHide:true,stdio:'ignore'});
    const closed=once(child,'exit');
    const stop = () => child.kill();
    process.once('SIGINT',stop); process.once('SIGTERM',stop);
    for (let i=0; i<60; i++) {
      const response=await fetch('http://127.0.0.1:'+port+'/login',{signal:AbortSignal.timeout(1500)}).catch(()=>null);
      if (response?.ok) break;
      if(i===59 || child.exitCode!==null) throw new Error('Preview não iniciou.');
      await delay(300);
    }
    mkdirSync(path.dirname(accessFile),{recursive:true});
    writeFileSync(accessFile,['Preview local do Explorador de bancos',origin,'','Conta de suporte fictícia','Usuário: leitura@example.test','Senha: '+reader,'',
      'Comercial e Laboratório usam bancos descartáveis, com tabelas de mesmo nome e dados diferentes.',
      'Para extrair o DDL, selecione Comercial e use Ações do banco → Extrair metadados.',
      'Para editar, expanda Laboratório → Tabelas → TESTE_EDICAO. Use Dados para inserir registros ou F2 para alterar a estrutura.',
      'As alterações deste ambiente de demonstração são descartadas quando a prévia é encerrada.','',
      'Administração dos convites no preview','Usuário: Administrator','Senha: '+admin].join('\r\n'),{encoding:'utf8',mode:0o600});
    console.log('Preview local disponível em '+origin);
    await closed;
    process.off('SIGINT',stop);process.off('SIGTERM',stop);
  } finally {
    if (child && child.exitCode===null && child.signalCode===null) { const closed=once(child,'exit'); child.kill(); await closed; }
    if (realpathSync(data)===data && path.dirname(data)===base && path.basename(data).startsWith('preview-')) rmSync(data,{recursive:true,maxRetries:4,retryDelay:200});
  }
}
