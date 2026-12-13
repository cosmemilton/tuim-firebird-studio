import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, get } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron, expect } from '@playwright/test';

// node tests/electron-flow.mjs <executable> <evidence-directory> [installer [previousInstaller]]
// With an installer the EXE must target a fresh electron-install-<id> folder.
const [executable, destination, installer, previousInstaller] = process.argv.slice(2);
if (!executable || !destination) throw new Error('Informe o executável e o diretório de evidências.');
const executablePath = installer ? path.resolve(executable) : realpathSync(executable);
const evidence = path.resolve(destination);
const root = path.resolve('.test-data');
mkdirSync(evidence, { recursive: true });
mkdirSync(root, { recursive: true });
const profile = mkdtempSync(path.join(realpathSync(root), 'electron-'));
const marker = randomUUID();
const guard = path.join(profile, '.teste-descartavel');
writeFileSync(guard, marker, { mode: 0o600, flag: 'wx' });
const report = [];
const connectionName = 'Banco de demonstração';
const check = expect.configure({ timeout: 20_000 });
let stage = 'inicialização';

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const field = (scope, name) => scope.getByLabel(name, { exact: true });
function requireCondition(ok) {
  if (!ok) throw new Error('Condição de teste não atendida.');
}
function pass() {
  report.push(stage);
  console.log('OK — ' + stage);
}
function disposable(directory) {
  return path.resolve(directory) === profile && path.dirname(profile) === realpathSync(root)
    && !lstatSync(profile).isSymbolicLink() && realpathSync(profile) === profile
    && existsSync(guard) && readFileSync(guard, 'utf8') === marker;
}

function setupApplication(update) {
  stage = update ? 'reinstalação isolada sobre o aplicativo existente' : 'instalação isolada em diretório vazio';
  requireCondition(process.platform === 'win32' && path.basename(executablePath) === 'Firebird Console.exe');
  const directory = path.dirname(executablePath);
  const parent = path.dirname(directory);
  requireCondition([realpathSync(tmpdir()), realpathSync(root)].includes(parent));
  requireCondition(/^electron-install-[a-z\d-]{6,}$/i.test(path.basename(directory)));
  if (!existsSync(directory) && !update) mkdirSync(directory);
  requireCondition(!lstatSync(directory).isSymbolicLink() && realpathSync(directory) === directory);
  const markerPath = path.join(directory, '.test-isolated');
  if (update) {
    requireCondition(lstatSync(markerPath).isFile() && lstatSync(executablePath).isFile());
  } else {
    requireCondition(readdirSync(directory).length === 0);
  }
  // NSIS requires /D= to be the last argument without quotes, including paths containing spaces.
  const release = !update && previousInstaller ? previousInstaller : installer;
  const result = spawnSync(realpathSync(release), ['/S', '/TESTISOLADO', '/D=' + directory], {
    windowsHide: true, windowsVerbatimArguments: true, stdio: 'ignore', timeout: 180_000,
    env: { ...process.env, TEMP: parent, TMP: parent },
  });
  if (result.status !== 0) throw new Error('Falha de instalação (NSIS ' + result.status + ').');
  requireCondition(lstatSync(markerPath).isFile() && lstatSync(executablePath).isFile());
  requireCondition(!lstatSync(directory).isSymbolicLink() && realpathSync(directory) === directory);
  pass();
}

function keyDigest() {
  requireCondition(disposable(profile));
  const directory = path.join(profile, 'profile');
  const file = path.join(directory, 'installation.key');
  requireCondition(lstatSync(directory).isDirectory() && lstatSync(file).isFile() && lstatSync(file).nlink === 1);
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function checkWindowsToken(app) {
  if (process.platform !== 'win32') return;
  stage = 'processo do aplicativo sem elevação';
  const pid = await app.evaluate(() => process.pid);
  requireCondition(Number.isSafeInteger(pid) && pid > 0);
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  // Only TOKEN_QUERY on our freshly launched process, no privilege changes.
  const script = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class DesktopElevation {
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll")] static extern bool GetTokenInformation(IntPtr token, int kind, out int value, int size, out int bytes);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static int Query(int pid) {
    using (var p = System.Diagnostics.Process.GetProcessById(pid)) {
      IntPtr token;
      if (!OpenProcessToken(p.Handle, 8, out token)) return 3;
      try {
        int value, bytes;
        if (!GetTokenInformation(token, 20, out value, 4, out bytes) || bytes != 4) return 3;
        return value == 0 ? 0 : 2;
      } finally { CloseHandle(token); }
    }
  }
}
'@
exit [DesktopElevation]::Query(${pid})
`;
  const result = spawnSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', script],
    { windowsHide: true, stdio: 'ignore', timeout: 20000 });
  if (result.status === 0) pass();
  else if (result.status === 2) throw new Error('Processo elevado.');
  else {
    const message = 'Sem confirmação do token de elevação do processo.';
    console.warn(message);
    report.push(message);
  }
}

async function assertPrivateWindow(app, page) {
  stage = 'perfil descartável e isolamento do processo';
  const actual = await app.evaluate(({ app }) => app.getPath('userData'));
  requireCondition(disposable(actual));
  await checkWindowsToken(app);
  stage = 'perfil descartável e isolamento do processo';
  await page.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/login(?:\?.*)?$/, { timeout: 45_000 });
  const preferences = await app.evaluate(({ BrowserWindow }) => {
    const windows = BrowserWindow.getAllWindows();
    const prefs = windows[0].webContents.getLastWebPreferences();
    return windows.length === 1 && prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && prefs.webSecurity !== false;
  });
  requireCondition(preferences);
  requireCondition(await page.evaluate(() => typeof window.require === 'undefined'
    && typeof window.process === 'undefined' && typeof window.firebirdLocalPicker === 'function'));
  const { origin, port } = new URL(page.url());
  const status = await new Promise((resolve, reject) => {
    const req = get({ host: '127.0.0.1', port, path: '/login', agent: false }, response => {
      response.resume();
      resolve(response.statusCode);
    });
    req.setTimeout(8_000, () => req.destroy());
    req.once('error', reject);
  });
  requireCondition(status === 403);
  pass();
  return origin;
}

async function checkNavigation(app, page, origin) {
  stage = 'bloqueio de outro destino local e de janelas externas';
  // A second loopback endpoint is the only navigation target. It never receives credentials.
  let requests = 0;
  const sink = createServer((_req, res) => {
    requests++;
    res.writeHead(403).end();
  });
  try {
    sink.listen({ host: '127.0.0.1', port: 0, exclusive: true });
    await once(sink, 'listening');
    const target = 'http://127.0.0.1:' + sink.address().port + '/isolamento';
    await page.evaluate(url => {
      window.open(url, '_blank');
      window.location.assign(url);
    }, target);
    await new Promise(resolve => setTimeout(resolve, 500));
    requireCondition(requests === 0 && app.windows().length === 1 && page.url() === origin + '/login');
    // Electron cancela a navegação antes de o Chromium avisar ao Playwright.
    // Termine a checagem voltando explicitamente à origem da janela de teste.
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' });
  } finally {
    sink.close();
    sink.closeAllConnections();
  }
  pass();
}

async function checkArtwork(page, selector, palette) {
  const name = 'tuim-' + palette;
  const icon = page.locator('link[rel~="icon"]');
  await check(icon).toHaveCount(1);
  await check(icon).toHaveAttribute('href', new RegExp(name));
  await check.poll(() => page.locator(selector).evaluate(element =>
    getComputedStyle(element, '::before').backgroundImage)).toContain(name);
  requireCondition(await icon.evaluate(async link => {
    const image = new Image();
    image.src = link.href;
    await image.decode();
    return image.naturalWidth === 256 && image.naturalHeight === 256;
  }));
}

async function setup(page, password, legacy) {
  stage = 'primeiro acesso sem senha padrão';
  const title = legacy ? /^Configurar o (console|Tuim)$/ : 'Configurar o Tuim';
  await check(page.getByRole('heading', { name: title })).toBeVisible();
  if (!legacy) {
    await checkArtwork(page, '.brand-symbol', 'claro');
    await page.screenshot({ path: path.join(evidence, 'setup-claro.png'), animations: 'disabled' });
    await button(page, 'Usar tema escuro').press('Enter');
    await checkArtwork(page, '.brand-symbol', 'escuro');
    await page.screenshot({ path: path.join(evidence, 'setup-escuro.png'), animations: 'disabled' });
    await button(page, 'Usar tema claro').press('Enter');
    await checkArtwork(page, '.brand-symbol', 'claro');
  }
  const initial = field(page, 'Nova senha');
  const confirmation = field(page, 'Confirmar senha');
  await check(initial).toHaveValue('');
  await check(confirmation).toHaveValue('');
  await check(button(page, 'Criar senha')).toBeEnabled();
  await page.locator('.access-form-body').screenshot({ path: path.join(evidence, 'primeiro-acesso.png'), animations: 'disabled' });
  pass();
  stage = 'confirmação divergente preserva o primeiro acesso';
  await initial.fill(password);
  await confirmation.fill(randomUUID());
  await button(page, 'Criar senha').click();
  const mismatch = page.getByRole('alert').filter({ hasText: 'As senhas não coincidem.' });
  await check(mismatch).toBeVisible();
  await check(mismatch).toBeHidden();
  await check(button(page, 'Criar senha')).toBeEnabled();
  pass();
  stage = 'criação da senha e retorno ao login';
  await confirmation.fill(password);
  await button(page, 'Criar senha').click();
  await check(button(page, 'Entrar')).toBeEnabled();
  pass();
}

async function login(page, password, second) {
  stage = second ? 'reabertura e autenticação com a senha original' : 'login local exclusivo do Administrator';
  await check(button(page, 'Entrar')).toBeEnabled();
  await check(field(page, 'Usuário')).toHaveValue('Administrator');
  await check(field(page, 'Usuário')).not.toBeEditable();
  await check(field(page, 'Senha')).toHaveValue('');
  await check(page.getByText(/Google|Esqueci a senha|Criar senha/i)).toHaveCount(0);
  if (second) await page.locator('.access-form-body').screenshot({ path: path.join(evidence, 'login.png'), animations: 'disabled' });
  await field(page, 'Senha').fill(password);
  await button(page, 'Entrar').click();
  await check(button(page, 'Registrar banco')).toBeVisible();
  pass();
}

const draftHost = 'servidor.example.test';
const aliasField = 'Caminho ou alias do banco';

async function checkFormActions(dialog, screenshot) {
  const browse = button(dialog, 'Procurar…');
  const footer = ['Cancelar', 'Testar conexão', 'Salvar conexão'].map(label => button(dialog, label));
  for (const action of [browse, ...footer]) {
    await check(action).toBeVisible();
    await check(action.locator('svg').first()).toBeVisible();
  }
  await check(browse.locator('.cm-sr-only')).toHaveText('Procurar…');
  requireCondition((await browse.boundingBox()).width <= 44);
  await check(dialog.page().getByRole('alert').filter({ hasText: /Registro atualizado|Banco registrado|Informe o usuário/i })).toHaveCount(0);
  await dialog.screenshot({ path: path.join(evidence, screenshot + '.png'), animations: 'disabled' });
  const [cancel, test, save] = await Promise.all(footer.map(item => item.boundingBox()));
  requireCondition(cancel.x < test.x && test.x < save.x);
}

async function checkPicker(page, dialog) {
  const browse = button(dialog, 'Procurar…');
  const host = field(dialog, 'Servidor Firebird');
  const port = field(dialog, 'Porta');
  const picker = page.getByRole('dialog', { name: 'Selecionar banco de dados', exact: true });
  await host.fill('');
  await port.fill('');
  await check(browse).toBeEnabled();
  await browse.press('Enter');
  await check(picker).toBeVisible();
  // Aguarde a raiz sem entrar em qualquer unidade, ler nomes ou capturar a lista.
  await check(field(picker, 'Filtrar nesta pasta')).toBeEnabled();
  await page.keyboard.press('Escape');
  await check(picker).toBeHidden();
  await check(browse).toBeFocused();
  await check(host).toHaveValue('');
  await check(port).toHaveValue('');
  await host.fill('localhost');
  await check(browse).toBeEnabled();
  await port.fill('3050');
  await check(browse).toBeEnabled();
  await host.fill(draftHost);
  await check(browse).toBeVisible();
  await check(browse).toHaveAttribute('aria-disabled', 'true');
  await browse.press('Enter');
  await check(picker).toBeHidden();
}

async function checkDraftError(page, dialog, name, message) {
  await field(dialog, 'Nome da conexão').fill(name);
  await button(dialog, 'Testar conexão').click();
  await check(page.getByRole('alert').filter({ hasText: message })).toBeVisible();
  await check(field(dialog, 'Nome da conexão')).toHaveValue(name);
  await check(field(dialog, aliasField)).toHaveValue('DEMONSTRACAO');
  await check(field(dialog, 'Servidor Firebird')).toHaveValue(draftHost);
  await check(field(dialog, 'Senha Firebird')).toHaveValue('');
  await button(dialog, 'Cancelar').click();
  await check(dialog).toBeHidden();
  await page.reload();
  await check(button(page, 'Registrar banco')).toBeVisible();
  await check(button(page, name).and(page.locator('[data-tree-node]'))).toHaveCount(0);
}

async function createConnection(page) {
  stage = 'cadastro, ícones e seletor com servidor e porta em branco';
  const register = button(page, 'Registrar banco');
  const dialog = page.getByRole('dialog', { name: 'Registrar banco', exact: true });
  await register.click();
  await check(dialog).toBeVisible();
  await check(dialog.getByText(/compartilh/i)).toHaveCount(0);
  await checkFormActions(dialog, 'registrar');
  await checkPicker(page, dialog);
  pass();
  stage = 'teste sem credenciais preserva o rascunho e não cria o registro';
  await field(dialog, aliasField).fill('DEMONSTRACAO');
  await checkDraftError(page, dialog, 'Cadastro provisório', /usuário e a senha Firebird/i);
  pass();

  stage = 'salvamento explícito de um registro pessoal de demonstração';
  await register.click();
  await field(dialog, 'Nome da conexão').fill(connectionName);
  await field(dialog, 'Servidor Firebird').fill(draftHost);
  await field(dialog, aliasField).fill('DEMONSTRACAO');
  await field(dialog, 'Usuário Firebird').fill('DEMO');
  await field(dialog, 'Senha Firebird').fill(randomUUID());
  await button(dialog, 'Salvar conexão').click();
  await check(dialog).toBeHidden();
  await check(button(page, connectionName).and(page.locator('[data-tree-node]'))).toBeVisible();
  pass();
}

async function openEdit(page) {
  await button(page, 'Ações de ' + connectionName).click();
  await page.getByRole('menuitem', { name: 'Editar registro', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Editar registro', exact: true });
  await check(field(dialog, 'Nome da conexão')).toHaveValue(connectionName);
  await check(field(dialog, 'Senha Firebird')).toHaveValue('');
  await check(dialog.getByRole('checkbox', { name: 'Remover senha salva' })).not.toBeChecked();
  return dialog;
}

async function editConnection(page) {
  stage = 'edição em tema escuro com seletor local e ícone indisponível no remoto';
  const dialog = await openEdit(page);
  await checkFormActions(dialog, 'editar-escuro');
  await checkPicker(page, dialog);
  pass();
  stage = 'teste com remoção marcada não utiliza a senha salva e não altera o registro';
  await dialog.getByText('Remover senha salva', { exact: true }).click();
  await check(field(dialog, 'Senha Firebird')).toBeDisabled();
  await checkDraftError(page, dialog, 'Edição provisória', /desmarque.*Remover senha salva/i);
  pass();
  stage = 'salvamento explícito do registro editado';
  const reopened = await openEdit(page);
  await check(field(reopened, aliasField)).toHaveValue('DEMONSTRACAO');
  await field(reopened, 'Role').fill('CONSULTA');
  await button(reopened, 'Salvar conexão').click();
  await check(reopened).toBeHidden();
  pass();
}

async function checkWorkspace(page) {
  stage = 'rotas exclusivas da versão web indisponíveis';
  const routes = ['/convite', '/convites', '/seguranca', '/historico-email', '/login/verificar',
    '/login/recuperar', '/login/redefinir', '/login/google/callback', '/administracao/email'];
  const statuses = await page.evaluate(paths => Promise.all(paths.map(async location => {
    try {
      const response = await fetch(location, { redirect: 'manual', cache: 'no-store' });
      return response.status;
    } catch { return 0; }
  })), routes);
  statuses.forEach((status, index) => {
    stage = 'restrição da rota ' + routes[index];
    requireCondition(status === 403);
  });
  stage = 'rotas exclusivas da versão web indisponíveis';
  pass();
  stage = 'explorador sem compartilhamento';
  await check(page.getByText(/Conexões compartilhadas|Compartilhadas comigo/)).toHaveCount(0);
  pass();
  await createConnection(page);
  stage = 'menu da conta e configurações pessoais';
  const trigger = button(page, 'Menu do usuário Administrator');
  await trigger.click();
  const menu = page.getByRole('group', { name: 'Opções da conta' });
  await check(menu.getByRole('link')).toHaveCount(1);
  await check(button(menu, 'Sair')).toBeVisible();
  await menu.getByRole('link', { name: 'Configurações', exact: true }).click();
  await check(page.getByRole('heading', { name: 'Clientes Firebird' })).toBeVisible();
  await check(page.getByRole('tab', { name: 'Aparência' })).toBeVisible();
  await check(page.getByText(/Envio de e-mail|Navegação por pastas|Google|MFA|Convites/i)).toHaveCount(0);
  await page.getByRole('tablist', { name: 'Configurações', exact: true }).screenshot({
    path: path.join(evidence, 'configuracoes.png'), animations: 'disabled',
  });
  await page.getByRole('tab', { name: 'Aparência', exact: true }).click();
  if (await page.locator('html').getAttribute('data-theme') !== 'cm-dark') {
    await button(page.getByRole('tabpanel', { name: 'Aparência' }), 'Usar tema escuro').click();
  }
  await check(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
  await page.getByRole('link', { name: 'Explorador de bancos', exact: true }).click();
  await check(button(page, 'Registrar banco')).toBeVisible();
  pass();
  await editConnection(page);
  stage = 'saída da conta antes de encerrar a janela';
  await trigger.click();
  await button(page, 'Sair').click();
  await check(button(page, 'Entrar')).toBeEnabled();
  pass();
}

async function checkWindow(app, page) {
  stage = 'título e tamanho mínimo da janela do Tuim';
  await check(page).toHaveTitle('Tuim Firebird Studio');
  requireCondition(await app.evaluate(({ app }) => app.getName() === 'Tuim Firebird Studio'));
  if (process.platform === 'win32') {
    const initial = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const size = win.getSize();
      win.setSize(640, 420);
      return size;
    });
    await page.waitForTimeout(450);
    const result = await app.evaluate(({ BrowserWindow, screen }) => {
      const win = BrowserWindow.getAllWindows()[0];
      const { workAreaSize, scaleFactor } = screen.getDisplayMatching(win.getBounds());
      return { workAreaSize, scaleFactor, minimum: win.getMinimumSize(), actual: win.getSize() };
    });
    const viewport = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    writeFileSync(path.join(evidence, 'window.json'), JSON.stringify({ initial, ...result, viewport }, null, 2));
    const { width, height } = result.workAreaSize;
    const expected = [Math.min(1024, width), Math.min(700, height)];
    for (const [axis, value] of expected.entries()) {
      requireCondition(Math.abs(result.minimum[axis] - value) <= 1 && Math.abs(result.actual[axis] - value) <= 1);
    }
  }
  pass();
}

async function checkTuimLayout(page, palette) {
  stage = 'marca, menu por teclado e ações do cadastro na janela mínima';
  await checkArtwork(page, '.console-emblem', palette);
  const logo = page.getByRole('link', { name: 'Tuim Firebird Studio — Início', exact: true });
  const account = button(page, 'Menu do usuário Administrator');
  await check(logo).toBeInViewport({ ratio: 1 });
  await check(account).toBeInViewport({ ratio: 1 });
  await account.press('Enter');
  await check(button(page, 'Sair')).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: path.join(evidence, 'menu-tuim-' + palette + '.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await check(account).toBeFocused();
  await button(page, 'Registrar banco').click();
  const dialog = page.getByRole('dialog', { name: 'Registrar banco', exact: true });
  for (const action of ['Cancelar', 'Testar conexão', 'Salvar conexão']) {
    await check(button(dialog, action)).toBeInViewport({ ratio: 1 });
  }
  requireCondition(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.screenshot({ path: path.join(evidence, 'cadastro-tuim-' + palette + '.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await check(dialog).toBeHidden();
  pass();
}

async function launch(password, second) {
  stage = second ? 'reabertura do executável' : 'abertura do executável';
  requireCondition(disposable(profile));
  const args = ['--user-data-dir=' + profile];
  if (process.env.E2E_DOUBLE_SCALE === '1') args.push('--force-device-scale-factor=2');
  const app = await _electron.launch({ executablePath, args,
    chromiumSandbox: true, timeout: 75_000 });
  try {
    const page = await app.firstWindow({ timeout: 45_000 });
    page.setDefaultTimeout(20_000);
    const origin = await assertPrivateWindow(app, page);
    const legacy = Boolean(previousInstaller && !second);
    if (!legacy) await checkWindow(app, page);
    if (!second) {
      await checkNavigation(app, page, origin);
      await setup(page, password, legacy);
    }
    const palette = second ? 'escuro' : 'claro';
    if (!legacy) {
      stage = 'login do Tuim na janela mínima';
      await check(page.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
      const theme = second ? 'cm-dark' : 'cm-green';
      if (await page.locator('html').getAttribute('data-theme') !== theme) {
        await button(page, 'Usar tema ' + palette).press('Enter');
      }
      await check(page.locator('html')).toHaveAttribute('data-theme', theme);
      await checkArtwork(page, '.brand-symbol', palette);
      await check(page.getByText('Senha criada. Entre com a nova senha.', { exact: true })).toBeHidden();
      await check(button(page, 'Entrar')).toBeInViewport({ ratio: 1 });
      await page.screenshot({ path: path.join(evidence, 'login-tuim-' + palette + '.png'), animations: 'disabled' });
      pass();
    }
    await login(page, password, second);
    if (!legacy) await checkTuimLayout(page, palette);
    if (!second) await checkWorkspace(page);
    else {
      stage = 'registro pessoal preservado na reabertura';
      await check(button(page, connectionName).and(page.locator('[data-tree-node]'))).toBeVisible();
      const edited = await openEdit(page);
      await check(field(edited, 'Role')).toHaveValue('CONSULTA');
      await button(edited, 'Cancelar').click();
      pass();
    }
  } finally {
    await app.close();
  }
}

try {
  const password = randomUUID();
  if (installer) setupApplication(false);
  await launch(password, false);
  stage = 'chave da instalação no perfil descartável';
  const before = keyDigest();
  if (installer) setupApplication(true);
  stage = 'chave da instalação preservada';
  requireCondition(keyDigest() === before);
  await launch(password, true);
  stage = 'chave da instalação preservada após nova abertura';
  requireCondition(keyDigest() === before);
  pass();
  writeFileSync(path.join(evidence, 'electron-flow.json'), JSON.stringify(report, null, 2));
} catch (error) {
  // Erros do Playwright podem incluir valores digitados e o ambiente de lançamento.
  const line = error.stack?.match(/electron-flow\.mjs:\d+/)?.[0];
  console.error('Falha em ' + stage + '.', error.name, line ?? '');
  process.exitCode = 1;
} finally {
  if (disposable(profile)) rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
}
