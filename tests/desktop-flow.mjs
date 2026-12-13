import { spawnSync } from 'node:child_process';
import { request } from 'node:http';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { submitLocalLogin } from '../e2e/support/local-login.ts';
import { chooseUserAction } from '../e2e/support/user-menu.ts';
import { passwordConfirmation } from '../e2e/support/password-confirmation.ts';

// Run the app in a child process so SQLite handles close before cleanup on Windows.
const testRoot = path.resolve('.test-data');
mkdirSync(testRoot, { recursive: true });
if (process.argv[2] !== '--run') {
  const temp = mkdtempDisposableSync(path.join(realpathSync(testRoot), 'desktop-'));
  try {
    const child = spawnSync(process.execPath, [process.argv[1], '--run', temp.path, ...process.argv.slice(2)], {
      stdio: 'inherit', windowsHide: true, timeout: 180_000,
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    temp.remove();
  }
} else {
  const fixture = realpathSync(process.argv[3]);
  if (path.dirname(fixture) !== realpathSync(testRoot) || !/^desktop-[\w-]{6}$/.test(path.basename(fixture))) {
    throw new Error('Diretório de teste inválido.');
  }
  // Exclusive creation prevents using a previous installation, even on manual invocation.
  const directory = path.join(fixture, 'data');
  mkdirSync(directory, { mode: 0o700 });
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory;
  const password = randomUUID();
  const setup = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/setup.ts', '--password-stdin'], {
    env: { ...process.env, FIREBIRD_CONSOLE_URL: 'http://127.0.0.1:12345' },
    input: password + '\n', encoding: 'utf8', windowsHide: true, timeout: 30_000,
  });
  if (setup.status !== 0) throw new Error('Falha ao preparar instalação descartável.');

  const { startDesktop } = await import('../scripts/desktop-server.mjs');
  const evidence = path.resolve(process.env.E2E_BROWSE_EVIDENCE || path.join(testRoot, 'desktop-evidence'));
  mkdirSync(evidence, { recursive: true });
  const windows = process.argv[4] === '--windows';
  const shared = process.argv[4] === '--shared';
  const launchOptions = windows ? { channel: 'msedge', headless: true, chromiumSandbox: true }
    : { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE, headless: true };
  const state = windows ? await windowsFixture(fixture) : syntheticProvider();
  let app;
  try {
    app = await startDesktop({ provider: state.provider, launchOptions });
    const { page, origin } = app;
    expect(new URL(origin).hostname).toBe('127.0.0.1');
    await verifyPrivateWindow(page, origin);
    page.setDefaultTimeout(12_000);
    if (page.url() !== origin + '/login') await page.goto(origin + '/login');
    await submitLocalLogin(page, 'Administrator', password);
    await expect(button(page, 'Registrar banco')).toBeVisible({ timeout: 15000 });
    if (windows) await state.exercise(page, password);
    else if (shared) await testSharedPicker(page, password, state.calls, evidence, directory);
    else await testPicker(page, password, state.calls, evidence);
  } catch (error) {
    process.exitCode = 1;
    if (windows) console.error('Falha no teste local do Edge.', error.name, error.stack?.match(/desktop-flow.mjs:\d+/)?.[0]);
    else console.error(error.message.split('Call log:')[0].split('ariaSnapshot:')[0]);
  } finally {
    await app?.close();
    state.dispose?.();
  }
}

// The ancestors come from the fixture path, never from a drive listing.
// The real provider only sees the disposable directory and its single file.
async function windowsFixture(fixture) {
  const folder = 'Pasta São Luís';
  const file = 'Base ação.fdb';
  const root = path.join(fixture, 'seletor');
  const full = path.join(root, folder, file);
  mkdirSync(root);
  mkdirSync(path.join(root, folder));
  writeFileSync(full, '', { flag: 'wx' });
  const prefix = root.split(path.sep);
  const { prepareWindowsPicker, usePersonalInstallation } = await import('../scripts/desktop-windows.mjs');
  process.chdir(fixture);
  delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
  process.env.FIREBIRD_CONSOLE_URL = 'https://console.example.test';
  expect(usePersonalInstallation()).toMatch(/rede/);
  process.env.FIREBIRD_CONSOLE_URL = 'http://localhost:3000';
  process.env.FIREBIRD_CONSOLE_BIND_ADDRESS = '0.0.0.0';
  expect(usePersonalInstallation()).toMatch(/rede/);
  process.env.FIREBIRD_CONSOLE_BIND_ADDRESS = '127.0.0.1';
  expect(usePersonalInstallation()).toBeUndefined();
  expect(process.env.FIREBIRD_CONSOLE_DATA_DIR === path.join(fixture, 'data')).toBe(true);
  const local = await prepareWindowsPicker();
  let operations = 0;
  async function provider({ op, parts }) {
    if (op === 'list' && parts.length < prefix.length && parts.every((item, i) => prefix[i] === item)) {
      return { entries: [{ kind: parts.length ? 'folder' : 'drive', name: prefix[parts.length] }] };
    }
    const selected = parts.join(path.sep);
    if (op === 'list' ? ![root, path.join(root, folder)].includes(selected) : selected !== full) return { error: 'denied' };
    operations++;
    return local.provider({ op, parts });
  }
  async function exercise(page, password) {
    await setBrowsing(page, password, true);
    await button(page, 'Registrar banco').click();
    await page.getByLabel('Servidor Firebird', { exact: true }).fill('localhost');
    let sent = false;
    page.on('request', req => {
      if (req.postData()?.includes(folder) || req.postData()?.includes(file)
        || req.headers()['content-type']?.includes('multipart/form-data')) sent = true;
    });
    await button(page, 'Procurar…').click();
    const picker = fileDialog(page);
    await button(picker, 'Abrir unidade ' + prefix[0]).click();
    for (const name of [...prefix.slice(1), folder]) await button(picker, 'Abrir pasta ' + name).click();
    await button(picker, 'Escolher ' + file).press('Enter');
    await button(picker, 'Selecionar').click();
    await expect(picker).toBeHidden();
    const field = page.getByLabel('Caminho ou alias do banco', { exact: true });
    await expect.poll(async () => (await field.inputValue()) === full).toBe(true);
    expect(sent).toBe(false);
    expect(operations).toBe(3);
    console.log('OK — Edge, login, provedor Windows, pasta e arquivo com acentos e espaços, caminho exato, sem upload.');
  }
  return { provider, dispose: local.dispose, exercise };
}

async function verifyPrivateWindow(page, origin) {
  for (const headers of [{}, { 'X-Forwarded-For': '127.0.0.1', Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    { Forwarded: 'for=127.0.0.1', 'X-Console-Private-Window': 'fake' }]) {
    const status = await new Promise((resolve, reject) => {
      request(origin + '/login', { headers, agent: false }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject).end();
    });
    expect(status).toBe(403);
  }
  const fakeGrant = await page.evaluate(() => window.firebirdLocalPicker('invalid', { op: 'list', parts: [] }));
  expect(fakeGrant).toEqual({ error: 'denied' });
}

function syntheticProvider() {
  const entry = (kind, name) => ({ kind, name });
  const tree = new Map([
    ['', [entry('drive', 'K:'), entry('drive', 'L:')]],
    ['K:', [entry('folder', 'Projetos'), entry('folder', 'Restrita'), entry('folder', 'Vazia')]],
    ['K:\\Projetos', [
      entry('folder', 'Faturamento'), entry('folder', 'Homologação'),
      entry('file', 'comercial.fdb'), entry('file', 'legado.gdb'), entry('file', 'vendas.ib'),
      ...Array.from({ length: 60 }, (_, index) => entry('file', 'vendas-' + String(index + 1).padStart(2, '0') + '.fdb')),
    ]],
    ['K:\\Vazia', []],
  ]);
  const calls = [];
  async function provider({ op, parts }) {
    calls.push({ op, parts });
    const key = parts.join('\\');
    if (op === 'list' && tree.has(key)) return { entries: tree.get(key) };
    if (op === 'pick' && tree.get(parts.slice(0, -1).join('\\'))?.some(
      item => item.kind === 'file' && item.name === parts.at(-1),
    )) return { path: key };
    return { error: 'denied' };
  }
  return { provider, calls };
}

function button(section, name) {
  return section.getByRole('button', { name, exact: true });
}

function fileDialog(page) {
  return page.getByRole('dialog', { name: 'Selecionar banco de dados', exact: true });
}

async function settings(page, tab) {
  await chooseUserAction(page, 'Configurações');
  await page.getByRole('tab', { name: tab, exact: true }).click();
  return page.getByRole('tabpanel', { name: tab });
}

async function home(page) {
  await page.getByRole('link', { name: 'Explorador de bancos', exact: true }).click();
  await expect(button(page, 'Registrar banco')).toBeVisible();
}

async function setBrowsing(page, password, enabled) {
  const panel = await settings(page, 'Explorador de bancos');
  const toggle = panel.getByRole('switch', { name: 'Permitir navegar pelas pastas do servidor' });
  await expect(toggle).toBeChecked({ checked: !enabled });
  await toggle.click();
  await button(panel, 'Salvar navegação por pastas').click();
  await passwordConfirmation(page, 'administrator').confirm(password);
  await home(page);
}

async function appearance(page, layout, theme) {
  const panel = await settings(page, 'Aparência');
  const root = page.locator('html');
  if (await root.getAttribute('data-layout') !== layout) {
    await button(panel, layout === 'a' ? 'Alternar para tema Cartões' : 'Alternar para tema Linha').click();
  }
  if (await root.getAttribute('data-theme') !== theme) {
    await button(panel, theme === 'cm-green' ? 'Usar tema claro' : 'Usar tema escuro').click();
  }
  await expect(root).toHaveAttribute('data-layout', layout);
  await expect(root).toHaveAttribute('data-theme', theme);
  await home(page);
}

async function capture(picker, evidence, layout, theme, prefix = 'seletor') {
  const page = picker.page();
  const measurements = [];
  for (const [width, height] of [[1391, 740], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await expect(picker).toBeVisible();
    await page.evaluate(async () => { await document.fonts.ready; });
    await expect.poll(() => picker.evaluate(node => {
      const { left, right, top, bottom } = node.getBoundingClientRect();
      return Math.max(node.scrollWidth - node.clientWidth, document.documentElement.scrollWidth - innerWidth,
        -left, right - innerWidth, -top, bottom - innerHeight);
    })).toBeLessThanOrEqual(1);
    await expect(button(picker, 'Selecionar')).toBeInViewport();
    await expect(button(picker, 'Cancelar')).toBeInViewport();
    await picker.screenshot({ path: path.join(evidence, [prefix, layout, theme, width].join('-') + '.png'), animations: 'disabled' });
    const box = await picker.boundingBox();
    measurements.push({ width, height, layout, theme, pickerWidth: box.width, pickerHeight: box.height });
  }
  return measurements;
}

async function testPicker(page, password, calls, evidence) {
  const dialog = page.getByRole('dialog', { name: /^(Registrar banco|Editar registro)$/ });
  const register = button(page, 'Registrar banco');
  const server = dialog.getByLabel('Servidor Firebird', { exact: true });
  const database = dialog.getByLabel('Caminho ou alias do banco', { exact: true });
  const browse = button(dialog, 'Procurar…');
  const child = fileDialog(page);
  const confirm = button(child, 'Selecionar');
  const picker = child.getByRole('region', { name: 'Unidades e pastas locais' });
  const up = button(picker, 'Pasta superior');
  const drive = button(picker, 'Abrir unidade K:');
  const projects = button(picker, 'Abrir pasta Projetos');
  const first = button(picker, 'Abrir pasta Faturamento');
  const file = button(picker, 'Escolher comercial.fdb');
  const edit = async () => {
    await button(page, 'Banco de demonstração').and(page.locator('[data-tree-node]')).press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Editar registro', exact: true }).click();
    await expect(dialog).toBeVisible();
  };
  await setBrowsing(page, password, true);
  await register.click();
  await dialog.getByLabel('Nome da conexão', { exact: true }).fill('Banco de demonstração');
  await server.fill('db.example.test');
  await expect(browse).toBeVisible();
  await expect(browse).toHaveAttribute("aria-disabled", "true");
  await browse.press("Enter");
  await expect(child).toBeHidden();
  await database.fill('MINHA_BASE');
  await expect(database).toHaveValue('MINHA_BASE');
  expect(calls).toHaveLength(0);
  await server.fill('localhost');
  await browse.press('Enter');
  await expect(child).toBeVisible();
  await expect(confirm).toBeDisabled();
  await expect(up).toBeDisabled();
  await expect(button(child, 'Voltar')).toBeDisabled();
  await expect(drive).toBeFocused();
  await expect(page.locator('.connection-dialog[role="dialog"][inert]')).toHaveCount(1);
  await button(child, 'Fechar').focus();
  await page.keyboard.press('Shift+Tab');
  await expect(button(child, 'Cancelar')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(button(child, 'Fechar')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(child).toBeHidden();
  await expect(browse).toBeFocused();
  await expect(database).toHaveValue('MINHA_BASE');
  await browse.press('Enter');
  await expect(drive).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(button(picker, 'Abrir unidade L:')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await expect(projects).toBeFocused();
  await button(picker, 'Abrir pasta Restrita').click();
  await expect(button(picker, 'Tentar novamente')).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'Acesso negado' })).toBeVisible();
  expect(calls.at(-1)).toEqual({ op: 'list', parts: ['K:', 'Restrita'] });
  await up.click();
  await button(picker, 'Abrir pasta Vazia').click();
  await expect(picker.getByText('Pasta sem bancos ou subpastas.')).toBeVisible();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(projects).toBeFocused();
  await projects.press('Enter');
  await expect(first).toBeFocused();
  await page.keyboard.press('End');
  await expect(button(picker, 'Escolher vendas-60.fdb')).toBeFocused();
  await expect(button(picker, 'Escolher vendas-60.fdb')).toBeInViewport();
  await page.keyboard.press('Home');
  await expect(first).toBeFocused();
  const filter = picker.getByLabel('Filtrar nesta pasta', { exact: true });
  const beforeFilter = calls.length;
  await page.keyboard.press('Shift+Tab');
  await expect(filter).toBeFocused();
  await filter.fill('xxxxx');
  await expect(picker.getByText('Nenhum nome corresponde ao filtro.')).toBeVisible();
  await filter.fill('  COMERCIAL  ');
  await filter.press('ArrowDown');
  await expect(file).toBeFocused();
  expect(calls).toHaveLength(beforeFilter);
  const trail = picker.getByRole('navigation', { name: 'Caminho atual' });
  await button(trail, 'Este computador').click();
  await expect(drive).toBeFocused();
  await button(child, 'Voltar').click();
  await expect(first).toBeFocused();
  await button(trail, 'Este computador').click();
  await drive.click();
  await projects.click();
  await file.press('Enter');
  await expect(confirm).toBeEnabled();
  await expect(child).toBeVisible();
  expect(calls.some(call => call.op === 'pick')).toBe(false);
  await button(child, 'Cancelar').click();
  await expect(child).toBeHidden();
  await expect(browse).toBeFocused();
  await expect(database).toHaveValue('MINHA_BASE');
  await expect(server).toHaveValue('localhost');
  await expect(dialog.getByLabel('Nome da conexão', { exact: true })).toHaveValue('Banco de demonstração');
  await browse.press('Enter');
  await expect(confirm).toBeDisabled();
  await drive.press('Enter');
  await projects.press('Enter');
  await file.press('Enter');
  await expect(confirm).toBeEnabled();
  await confirm.press('Enter');
  await expect(child).toBeHidden();
  await expect(database).toHaveValue('K:\\Projetos\\comercial.fdb');
  await expect(browse).toBeFocused();
  expect(calls.at(-1)).toEqual({ op: 'pick', parts: ['K:', 'Projetos', 'comercial.fdb'] });
  await button(dialog, 'Salvar conexão').click();
  await expect(dialog).toBeHidden();

  const measurements = [];
  for (const [layout, theme] of [['a', 'cm-green'], ['a', 'cm-dark'], ['b', 'cm-dark'], ['b', 'cm-green']]) {
    await appearance(page, layout, theme);
    await edit();
    await expect(database).toHaveValue('K:\\Projetos\\comercial.fdb');
    await browse.click();
    await drive.click();
    await projects.click();
    await expect(first).toBeFocused();
    const name = layout === 'a' ? 'legado.gdb' : 'vendas.ib';
    await button(picker, 'Escolher ' + name).click();
    await expect(confirm).toBeEnabled();
    await expect(page.getByRole('alert').filter({ hasText: /Acesso negado|Banco registrado|salv|atualiz/i })).toHaveCount(0, { timeout: 12_000 });
    measurements.push(...await capture(child, evidence, layout, theme));
    if (theme === 'cm-green') {
      await page.keyboard.press('Escape');
      await expect(child).toBeHidden();
      await expect(browse).toBeFocused();
      await expect(database).toHaveValue('K:\\Projetos\\comercial.fdb');
    } else {
      await confirm.click();
      await expect(child).toBeHidden();
      await expect(browse).toBeFocused();
      await expect(database).toHaveValue('K:\\Projetos\\' + name);
    }
    await button(dialog, 'Cancelar').click();
    await expect(dialog).toBeHidden();
  }
  const total = calls.length;
  await setBrowsing(page, password, false);
  await edit();
  await expect(server).toHaveValue('localhost');
  await expect(browse).toHaveCount(0);
  await expect(database).toHaveValue('K:\\Projetos\\comercial.fdb');
  expect(calls).toHaveLength(total);
  writeFileSync(path.join(evidence, 'desktop-flow.json'), JSON.stringify({ measurements, calls }, null, 2));
  console.log('OK — login, chave ligada/desligada, remoto manual, negação, teclado, registro, edição e 8 capturas.');
}

async function acceptTestInvitation(page, password) {
  await chooseUserAction(page, 'Convites de acesso');
  await button(page, 'Novo convite').click();
  await page.getByLabel('E-mail da pessoa', { exact: true }).fill('suporte@example.test');
  await button(page, 'Gerar convite').click();
  const link = await page.getByLabel('Link do convite', { exact: true }).inputValue();
  expect(new URL(link).origin).toBe(new URL(page.url()).origin);
  await chooseUserAction(page, 'Sair');
  await expect(button(page, 'Entrar')).toBeVisible();
  await page.goto(link);
  await page.getByLabel('Nome', { exact: true }).fill('Pessoa de suporte');
  await page.getByLabel('Crie sua senha', { exact: true }).fill(randomUUID());
  await button(page, 'Ativar conta').click();
  await expect(button(page, 'Entrar')).toBeVisible();
  await submitLocalLogin(page, 'Administrator', password);
  await expect(button(page, 'Registrar banco')).toBeVisible();
}

async function testSharedPicker(page, password, calls, evidence, directory) {
  const folder = path.join(directory, 'bancos', 'Homologação');
  const file = path.join(folder, 'comercial.fdb');
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, '', { flag: 'wx' });
  writeFileSync(path.join(folder, 'outro.txt'), '', { flag: 'wx' });
  await acceptTestInvitation(page, password);
  await setBrowsing(page, password, true);
  const parent = page.getByRole('dialog', { name: 'Registrar banco', exact: true });
  const database = parent.getByLabel('Caminho ou alias do banco', { exact: true });
  const browse = button(parent, 'Procurar…');
  const child = fileDialog(page);
  const picker = child.getByRole('region', { name: 'Pastas do servidor' });
  const trail = picker.getByRole('navigation', { name: 'Caminho atual' });
  const measurements = [];
  for (const [layout, theme] of [['a', 'cm-green'], ['b', 'cm-dark']]) {
    await appearance(page, layout, theme);
    await button(page, 'Registrar banco').click();
    await parent.getByLabel('Servidor Firebird', { exact: true }).fill('127.0.0.1');
    await database.fill('ALIAS_ORIGINAL');
    await browse.click();
    await expect(child).toContainText(/instalação compartilhada/i);
    await expect(child).toContainText('Pasta autorizada');
    await expect(trail).toHaveText('bancos');
    await expect(button(child, 'Pasta superior')).toBeDisabled();
    await expect(child.getByRole('button', { name: /^Abrir unidade / })).toHaveCount(0);
    await button(picker, 'Abrir pasta Homologação').press('Enter');
    await expect(trail).toContainText('Homologação');
    await button(picker, 'Escolher comercial.fdb').press('Enter');
    await expect(button(child, 'Selecionar')).toBeEnabled();
    await expect(child).not.toContainText('outro.txt');
    expect((await child.innerText()).includes(directory)).toBe(false);
    await expect(page.getByRole('alert').filter({ hasText: /salv|atualiz/i })).toHaveCount(0, { timeout: 12_000 });
    measurements.push(...await capture(child, evidence, layout, theme, 'compartilhada'));
    await page.screenshot({ path: path.join(evidence, 'janela-compartilhada-' + theme + '.png'), animations: 'disabled' });
    if (theme === 'cm-green') {
      await button(child, 'Cancelar').click();
      await expect(database).toHaveValue('ALIAS_ORIGINAL');
    } else {
      await button(child, 'Selecionar').click();
      await expect.poll(async () => (await database.inputValue()) === file).toBe(true);
    }
    await expect(child).toBeHidden();
    await expect(browse).toBeFocused();
    await button(parent, 'Cancelar').click();
    await expect(parent).toBeHidden();
    expect(calls).toHaveLength(0);
  }
  writeFileSync(path.join(evidence, 'shared-flow.json'), JSON.stringify({ measurements, calls }, null, 2));
  console.log('OK — convite aceito, Administrator restrito à pasta bancos, sem chamadas nativas e 4 capturas.');
}
