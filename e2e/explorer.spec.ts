import { randomUUID } from 'node:crypto';
import { mkdtempDisposableSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { passwordConfirmation } from './support/password-confirmation';
import { chooseUserAction } from './support/user-menu';
import { login } from './support/local-login';

test.use({ actionTimeout: 15_000 });

async function loginAndExpectMenu(page: Page, identifier: string, password: string) {
  await login(page, identifier, password);
  await expect(page.getByRole('navigation', { name: 'Menu principal' })).toBeVisible();
}

async function enterExplorer(page: Page) {
  const link = page.getByRole('link', { name: 'Explorador de bancos', exact: true });
  if (new URL(page.url()).pathname !== '/') await link.click();
  await expect(page.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
  await expect(link).toHaveCount(0);
}

async function chooseConnectionAction(page: Page, name: string, action: string) {
  await page.getByRole('button', { name: `Ações de ${name}`, exact: true }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function checkConnectionDialog(dialog: Locator, mode: 'cadastro' | 'edicao') {
  const page = dialog.page();
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const browse = button('Procurar…');
  const cancel = button('Cancelar');
  const probe = button('Testar conexão');
  const save = button('Salvar conexão');
  for (const action of [browse, cancel, probe, save]) {
    await expect(action).toBeVisible();
    await expect(action.locator('svg').first()).toBeVisible();
  }
  await expect(browse.locator('.cm-sr-only')).toHaveText('Procurar…');
  expect((await browse.boundingBox())!.width).toBeLessThanOrEqual(44);
  const original = await page.locator('html').getAttribute('data-theme');
  const viewport = page.viewportSize()!;
  await expect(page.getByRole('alert').filter({ hasText: /Não foi possível carregar|Para testar|Informe o usuário/i })).toHaveCount(0);
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of ['cm-green', 'cm-dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      await expect.poll(() => dialog.evaluate(root => {
        const rect = root.getBoundingClientRect();
        return Math.max(document.documentElement.scrollWidth - innerWidth, root.scrollWidth - root.clientWidth,
          -rect.left, rect.right - innerWidth);
      })).toBeLessThanOrEqual(1);
      const [left, test, right] = await Promise.all([cancel, probe, save].map(async action =>
        action.evaluate(element => element.getBoundingClientRect().toJSON())));
      expect(left.left).toBeLessThan(right.left);
      for (const action of [cancel, probe, save]) await expect(action).toBeInViewport({ ratio: .98 });
      expect(test.right).toBeLessThanOrEqual(right.left + 1);
      if (width > 390) expect(left.right).toBeLessThan(test.left);
      const dir = process.env.E2E_BROWSE_EVIDENCE;
      if (dir) await dialog.screenshot({ path: path.join(dir, `${mode}-${width}-${theme}.png`), animations: 'disabled' });
    }
  }
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, original ?? 'cm-green');
  await page.setViewportSize(viewport);
}

async function checkBrowseLayout(panel: Locator, name: string) {
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate(element => {
    const rect = element.getBoundingClientRect();
    return Math.max(document.documentElement.scrollWidth - innerWidth, element.scrollWidth - element.clientWidth,
      -rect.left, rect.right - innerWidth);
  })).toBeLessThanOrEqual(1);
  const dir = process.env.E2E_BROWSE_EVIDENCE;
  if (!dir) return;
  const page = panel.page();
  await expect(page.getByText(/^Convite criado\./).first()).toBeHidden();
  const original = await page.locator('html').getAttribute('data-theme');
  for (const theme of ['cm-green', 'cm-dark']) {
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    await panel.screenshot({ path: path.join(dir, name + '-' + theme + '.png'), animations: 'disabled' });
  }
  await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, original ?? 'cm-green');
}

test('cadastro manual, seleção por pasta e compartilhamento individual de uma conexão', async ({ page, browser, baseURL }) => {
  test.setTimeout(240_000);
  const password = process.env.E2E_ADMIN_PASSWORD!;
  const email = 'suporte-' + randomUUID() + '@example.test';
  const supportPassword = randomUUID();
  const other = await browser.newContext({ baseURL });
  const support = await other.newPage();
  const folder = mkdtempDisposableSync(path.join(tmpdir(), 'explorer-ui-'));
  const host = '127.0.0.1';
  const port = new URL(baseURL!).port;
  const library = path.join(folder.path, process.platform === 'win32' ? 'fbclient.dll' : 'libfbclient.so');
  writeFileSync(library, '');
  try {
    await loginAndExpectMenu(page, 'Administrator', password);
    await chooseUserAction(page, 'Convites de acesso');
    await page.getByRole('button', { name: 'Novo convite' }).click();
    await page.getByLabel('E-mail da pessoa').fill(email);
    await page.getByRole('button', { name: 'Gerar convite', exact: true }).click();
    await support.goto(await page.getByLabel('Link do convite', { exact: true }).inputValue());
    await support.getByLabel('Nome', { exact: true }).fill('Suporte Explorador');
    await support.getByLabel('Crie sua senha').fill(supportPassword);
    await support.getByRole('button', { name: 'Ativar conta' }).click();
    await expect(support.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
    await loginAndExpectMenu(support, email, supportPassword);
    await enterExplorer(support);
    const myDialog = support.getByRole('dialog');
    await support.getByRole('button', { name: 'Registrar banco', exact: true }).click();
    await myDialog.getByLabel('Nome da conexão', { exact: true }).fill('Laboratório');
    await myDialog.getByLabel('Servidor Firebird', { exact: true }).fill(host);
    await myDialog.getByLabel('Porta', { exact: true }).fill(port);
    await expect(myDialog.getByRole('button', { name: 'Procurar…', exact: true })).toHaveCount(0);
    await expect(myDialog.getByRole('switch', { name: 'Compartilhar esta conexão' })).toHaveCount(0);
    await myDialog.getByLabel('Caminho ou alias do banco', { exact: true }).fill('LAB_HML');
    await myDialog.getByLabel('Role', { exact: true }).fill('CONSULTA');
    await myDialog.getByRole('button', { name: 'Salvar conexão' }).click();
    await expect(myDialog).toHaveCount(0);
    await support.reload();
    await expect(support.getByText('Laboratório', { exact: true }).first()).toBeVisible();

    await chooseUserAction(page, 'Configurações');
    const explorerTab = page.getByRole('tab', { name: 'Explorador de bancos', exact: true });
    await explorerTab.click();
    const config = page.getByRole('tabpanel', { name: 'Explorador de bancos', exact: true });
    const allow = config.getByRole('switch', { name: 'Permitir navegar pelas pastas do servidor' });
    const saveFolders = config.getByRole('button', { name: 'Salvar navegação por pastas', exact: true });
    const saveClients = config.getByRole('button', { name: 'Salvar clientes Firebird', exact: true });
    const clientName = config.getByLabel('Nome do cliente', { exact: true });
    const clientPath = config.getByLabel('Caminho da biblioteca', { exact: true });
    const confirmation = passwordConfirmation(page, 'administrator');
    await expect(config.getByRole('form')).toHaveCount(2);
    for (const label of ['Servidor Firebird', 'Porta', 'Pasta publicada pelo console', 'Pasta equivalente no servidor Firebird', 'Senha atual do Administrator']) {
      await expect(config.getByLabel(label, { exact: true })).toHaveCount(0);
    }
    await expect(allow).not.toBeChecked();
    await config.getByRole('button', { name: 'Adicionar cliente', exact: true }).click();
    await clientName.fill('Cliente homologado');
    await checkBrowseLayout(config, 'configuracoes-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
    await checkBrowseLayout(config, 'configuracoes-celular');
    await page.setViewportSize({ width: 1280, height: 800 });

    // An incomplete client must neither block the other form nor be saved with it.
    await allow.click();
    await saveFolders.click();
    await expect(page.getByRole('dialog', { name: 'Salvar navegação por pastas', exact: true })).toBeVisible();
    await confirmation.cancel();
    await expect(allow).toBeChecked();
    await saveFolders.click();
    await confirmation.confirm(password);
    await expect(clientName).toHaveValue('Cliente homologado');
    await expect(clientPath).toHaveValue('');

    // Leave an unsaved switch change while committing the client profile.
    await allow.click();
    await expect(allow).not.toBeChecked();
    await clientPath.fill(library);
    await saveClients.click();
    await expect(page.getByRole('dialog', { name: 'Salvar clientes Firebird', exact: true })).toBeVisible();
    await confirmation.cancel();
    await expect(clientName).toHaveValue('Cliente homologado');
    await saveClients.click();
    await confirmation.rejectInvalid();
    await expect(clientName).toHaveValue('Cliente homologado');
    await confirmation.confirm(password);
    await expect(allow).not.toBeChecked();
    await page.reload();
    await explorerTab.click();
    await expect(allow).toBeChecked();
    await expect(clientName).toHaveValue('Cliente homologado');
    await expect(clientPath).toHaveValue(library);
    await enterExplorer(page);
    await expect(page.getByText('Laboratório', { exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Registrar banco', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Registrar banco', exact: true });
    await dialog.getByLabel('Nome da conexão', { exact: true }).fill('Comercial');
    await dialog.getByLabel('Ambiente', { exact: true }).fill('Homologação');
    await dialog.getByLabel('Role', { exact: true }).fill('CONSULTA');
    const server = dialog.getByLabel('Servidor Firebird', { exact: true });
    const serverPort = dialog.getByLabel('Porta', { exact: true });
    const databasePath = dialog.getByLabel('Caminho ou alias do banco', { exact: true });
    const browse = dialog.getByRole('button', { name: 'Procurar…', exact: true });
    const picker = page.getByRole('dialog', { name: 'Selecionar banco de dados', exact: true });
    await expect(browse).toBeEnabled();
    await checkConnectionDialog(dialog, 'cadastro');
    await server.fill('firebird.example.test');
    await serverPort.fill(port);
    await expect(browse).toBeVisible();
    await expect(browse).toHaveAttribute('aria-disabled', 'true');
    await browse.hover();
    await expect(page.getByRole('tooltip').filter({ hasText: /remoto/i })).toBeVisible();
    await browse.focus();
    await expect(browse).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(picker).toHaveCount(0);
    await databasePath.fill('D:\\Dados\\remoto.fdb');
    await expect(databasePath).toHaveValue('D:\\Dados\\remoto.fdb');
    for (const local of ['localhost', '::1', host]) {
      await server.fill(local);
      await expect(browse).toBeVisible();
      await expect(browse).toBeEnabled();
    }
    for (const invalidPort of ['0', '65536']) {
      await serverPort.fill(invalidPort);
      await expect(browse).toBeVisible();
      await expect(browse).toHaveAttribute('aria-disabled', 'true');
    }
    await serverPort.fill(port);
    await databasePath.fill('COMERCIAL_HML');
    await dialog.getByRole('combobox', { name: 'Cliente Firebird' }).click();
    await page.getByRole('option', { name: 'Cliente homologado', exact: true }).click();
    const folders = picker.getByRole('region', { name: 'Pastas do servidor', exact: true });
    const openFolder = folders.getByRole('button', { name: 'Abrir pasta Homologacao', exact: true });
    const file = folders.getByRole('button', { name: 'Escolher comercial.fdb', exact: true });
    const up = picker.getByRole('button', { name: 'Pasta superior', exact: true });
    const cancel = picker.getByRole('button', { name: 'Cancelar', exact: true });
    const select = picker.getByRole('button', { name: 'Selecionar', exact: true });
    async function openDatabases() {
      await browse.press('Enter');
      await expect(picker).toContainText(/Pasta autorizada/i);
      await expect(openFolder).toBeFocused();
      await expect(picker.getByRole('navigation', { name: 'Caminho atual' })).toHaveText('bancos');
      await expect(up).toBeDisabled();
      await expect(select).toBeDisabled();
    }
    async function expectDraftPreserved() {
      await expect(picker).toBeHidden();
      await expect(dialog).toBeVisible();
      await expect(browse).toBeFocused();
      await expect(databasePath).toHaveValue('COMERCIAL_HML');
      await expect(dialog.getByLabel('Nome da conexão', { exact: true })).toHaveValue('Comercial');
      await expect(dialog.getByLabel('Ambiente', { exact: true })).toHaveValue('Homologação');
      await expect(dialog.getByLabel('Role', { exact: true })).toHaveValue('CONSULTA');
    }
    await openDatabases();
    await page.keyboard.press('Enter');
    await expect(file).toBeFocused();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(openFolder).toBeVisible();
    await cancel.click();
    await expectDraftPreserved();
    await server.fill('firebird.example.test');
    await expect(picker).toHaveCount(0);
    await expect(browse).toHaveAttribute('aria-disabled', 'true');
    await server.fill(host);
    await openDatabases();
    await expect(picker.getByText('console.sqlite', { exact: true })).toHaveCount(0);
    await checkBrowseLayout(picker, 'bancos-desktop');
    await page.keyboard.press('Escape');
    await expectDraftPreserved();
    await openDatabases();
    await page.keyboard.press('Enter');
    await expect(file).toBeVisible();
    await expect(picker.getByText('privado.txt', { exact: true })).toHaveCount(0);
    await up.click();
    await expect(openFolder).toBeVisible();
    await openFolder.click();
    const filter = picker.getByLabel('Filtrar nesta pasta', { exact: true });
    await filter.fill('ausente');
    await expect(file).toHaveCount(0);
    await filter.fill('COMERCIAL');
    await file.click();
    await expect(select).toBeEnabled();
    await cancel.click();
    await expectDraftPreserved();

    await page.setViewportSize({ width: 390, height: 844 });
    await browse.click();
    await openFolder.click();
    await expect(file).toBeVisible();
    await checkBrowseLayout(picker, 'bancos-celular');
    await file.press('Enter');
    await expect(select).toBeEnabled();
    await select.press('Enter');
    await expect(picker).toBeHidden();
    await expect(dialog).toBeVisible();
    await expect(browse).toBeFocused();
    await expect(server).toHaveValue(host);
    await expect(serverPort).toHaveValue(port);
    const selectedFile = await databasePath.inputValue();
    expect(path.isAbsolute(selectedFile)).toBe(true);
    expect(path.relative(realpathSync('.test-data'), selectedFile).split(path.sep))
      .toEqual([expect.stringMatching(/^e2e-[\w-]+$/), 'bancos', 'Homologacao', 'comercial.fdb']);
    await page.setViewportSize({ width: 1280, height: 800 });
    if (process.env.E2E_REGISTRATION_PREVIEW) {
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: process.env.E2E_REGISTRATION_PREVIEW, mask: [databasePath], style: '.cm-toast__viewport { visibility: hidden; }' });
    }
    // The selected library is an empty fixture. No Firebird service is contacted.
    const badClient = page.getByRole('alert').filter({ hasText: 'Não foi possível carregar o cliente Firebird.' });
    const testDraft = dialog.getByRole('button', { name: 'Testar conexão', exact: true });
    await dialog.getByLabel('Usuário Firebird', { exact: true }).fill('TESTE_LOCAL');
    await dialog.getByLabel('Senha Firebird', { exact: true }).fill(randomUUID());
    await testDraft.press('Enter');
    await expect(badClient).toBeVisible({ timeout: 30_000 });
    await expect(badClient).not.toContainText(folder.path);
    await expect(dialog).toBeVisible();
    await expect(databasePath).toHaveValue(selectedFile);
    await dialog.getByRole('switch', { name: 'Compartilhar esta conexão' }).click();
    await dialog.getByText('Suporte Explorador', { exact: true }).click();
    await expect(dialog.getByRole('checkbox', { name: /Suporte Explorador/ })).toBeChecked();
    await dialog.getByRole('button', { name: 'Salvar conexão' }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    const commercial = page.getByRole('button', { name: 'Comercial', exact: true });
    await expect(commercial).toHaveCount(1);
    await chooseConnectionAction(page, 'Comercial', 'Editar registro');
    const edit = page.getByRole('dialog', { name: 'Editar registro', exact: true });
    const editProbe = edit.getByRole('button', { name: 'Testar conexão', exact: true });
    const editPassword = edit.getByLabel('Senha Firebird', { exact: true });
    const editPath = edit.getByLabel('Caminho ou alias do banco', { exact: true });
    const editBrowse = edit.getByRole('button', { name: 'Procurar…', exact: true });
    const editServer = edit.getByLabel('Servidor Firebird', { exact: true });
    await expect(editPassword).toHaveValue('');
    await expect(edit.getByLabel('Usuário Firebird', { exact: true })).toHaveValue('TESTE_LOCAL');
    await expect(badClient).toBeHidden();
    await editProbe.click();
    await expect(badClient).toBeVisible({ timeout: 30_000 });
    await expect(editPassword).toHaveValue('');
    await edit.getByText('Remover senha salva', { exact: true }).click();
    await expect(editPassword).toBeDisabled();
    await editProbe.click();
    await expect(page.getByRole('alert').filter({ hasText: /desmarque.*Remover senha salva/i })).toBeVisible();
    await edit.getByText('Remover senha salva', { exact: true }).click();
    await editPath.fill('OUTRO_ALIAS');
    await editProbe.click();
    await expect(page.getByRole('alert').filter({ hasText: /Informe o usuário e a senha Firebird/i })).toBeVisible();
    await editServer.fill('firebird.example.test');
    await expect(editBrowse).toHaveAttribute('aria-disabled', 'true');
    await editServer.clear();
    await edit.getByLabel('Porta', { exact: true }).clear();
    await editBrowse.press('Enter');
    await expect(openFolder).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(editBrowse).toBeFocused();
    await expect(editServer).toHaveValue('');
    await expect(edit.getByLabel('Porta', { exact: true })).toHaveValue('');
    await expect(editPath).toHaveValue('OUTRO_ALIAS');
    await checkConnectionDialog(edit, 'edicao');
    await edit.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await page.reload();
    await chooseConnectionAction(page, 'Comercial', 'Editar registro');
    await expect(editPath).toHaveValue(selectedFile);
    await expect(editServer).toHaveValue(host);
    await expect(edit.getByRole('checkbox', { name: 'Remover senha salva' })).not.toBeChecked();
    await edit.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await support.reload();
    const shared = support.getByRole('button', { name: 'Comercial', exact: true });
    await expect(shared).toBeVisible();
    await shared.click();
    const sharedDetails = support.getByRole('region', { name: 'Detalhes da conexão' });
    await expect(sharedDetails.getByText('Cliente homologado', { exact: true })).toBeVisible();
    const sharedFile = sharedDetails.getByText(selectedFile, { exact: true });
    await expect(sharedFile).toBeVisible();
    await shared.press('Shift+F10');
    await expect(support.getByRole('menuitem', { name: 'Editar registro' })).toHaveCount(0);
    const testAction = support.getByRole('menuitem', { name: 'Testar conexão', exact: true });
    await expect(testAction).toBeFocused();
    await testAction.press('Enter');
    const temporary = support.getByRole('dialog', { name: 'Testar conexão', exact: true });
    await expect(temporary.getByLabel('Usuário Firebird', { exact: true })).toHaveValue('');
    await temporary.getByLabel('Usuário Firebird', { exact: true }).fill('TEMPORARIO');
    await temporary.getByLabel('Senha Firebird', { exact: true }).fill(randomUUID());
    await temporary.getByRole('button', { name: 'Testar conexão', exact: true }).click();
    const invalidClient = support.getByRole('alert').filter({ hasText: 'Não foi possível carregar o cliente Firebird.' });
    await expect(invalidClient).toBeVisible({ timeout: 30_000 });
    await expect(invalidClient).not.toContainText(folder.path);
    await temporary.getByRole('button', { name: 'Cancelar' }).click();
    await support.reload();
    await shared.click();
    await chooseConnectionAction(support, 'Comercial', 'Minhas credenciais');
    const credentials = support.getByRole('dialog', { name: 'Minhas credenciais' });
    await expect(credentials.getByLabel('Usuário Firebird', { exact: true })).toHaveValue('');
    await credentials.getByLabel('Usuário Firebird', { exact: true }).fill('ANALISTA');
    await credentials.getByLabel('Senha Firebird', { exact: true }).fill(randomUUID());
    await credentials.getByRole('button', { name: 'Salvar credenciais' }).click();
    await expect(credentials).toHaveCount(0);
    await expect(sharedDetails.getByText('ANALISTA', { exact: true })).toBeVisible();
    await chooseConnectionAction(support, 'Comercial', 'Testar conexão');
    await expect(invalidClient).toBeVisible({ timeout: 30_000 });
    await expect(temporary).toHaveCount(0);
    if (process.env.E2E_EXPLORER_PREVIEW) {
      await support.setViewportSize({ width: 1440, height: 850 });
      await support.getByRole('button', { name: 'Ações de Comercial' }).click();
      await support.evaluate(() => document.fonts.ready.then(() => undefined));
      await support.screenshot({ path: process.env.E2E_EXPLORER_PREVIEW, fullPage: true,
        mask: [support.getByText(selectedFile, { exact: true })], style: '.cm-toast__viewport { visibility: hidden; }' });
      await support.keyboard.press('Escape');
    }
    await support.setViewportSize({ width: 390, height: 844 });
    expect(await support.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const appearance = support.getByRole('region', { name: 'Aparência', exact: true });
    await expect(support.getByRole('banner').getByRole('group', { name: 'Aparência' })).toHaveCount(0);
    await chooseUserAction(support, 'Configurações');
    await expect(support).toHaveURL(new URL('/configuracoes', baseURL).href);
    await expect(support.getByRole('tab', { name: 'Envio de e-mail' })).toHaveCount(0);
    await expect(support.getByRole('tab', { name: 'Explorador de bancos' })).toHaveCount(0);
    await expect(appearance.getByRole('button', { name: 'Alternar para tema Linha' })).toHaveText('Cartões');
    await appearance.getByRole('button', { name: 'Alternar para tema Linha' }).press('Enter');
    await expect(support.locator('html')).toHaveAttribute('data-layout', 'b');
    const assertHeaderInset = async (width: number) => {
      await support.setViewportSize({ width, height: 850 });
      await enterExplorer(support);
      await shared.click();
      const header = support.locator('.catalog-header');
      await expect(header).toBeVisible();
      const inset = await header.evaluate(element => {
        const left = element.getBoundingClientRect().left;
        const x = (selector: string) => element.querySelector(selector)!.getBoundingClientRect().left - left;
        return { breadcrumb: x('.catalog-breadcrumb'), icon: x('.catalog-hero-icon'), tab: x('.catalog-tab-group') };
      });
      for (const value of Object.values(inset)) expect(value).toBeGreaterThanOrEqual(width > 760 ? 12 : 5);
      expect(Math.abs(inset.breadcrumb - inset.icon)).toBeLessThan(1);
      expect(await support.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    };
    await assertHeaderInset(390);
    await assertHeaderInset(1440);
    await chooseUserAction(support, 'Configurações');
    await appearance.getByRole('button', { name: 'Usar tema escuro' }).click();
    await expect(support.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
    await support.reload();
    await expect(support.locator('html')).toHaveAttribute('data-layout', 'b');
    await expect(appearance.getByRole('button', { name: 'Usar tema claro' })).toHaveText('Escuro');
    await assertHeaderInset(1440);
    await assertHeaderInset(390);
    await page.getByRole('button', { name: 'Ações de Comercial' }).click();
    await page.getByRole('menuitem', { name: 'Remover registro' }).click();
    await page.getByRole('dialog', { name: 'Remover registro' }).getByRole('button', { name: 'Remover registro' }).click();
    await expect(page.getByRole('button', { name: 'Comercial', exact: true })).toHaveCount(0);
    await enterExplorer(support);
    await support.reload();
    await expect(support.getByRole('button', { name: 'Comercial', exact: true })).toHaveCount(0);
    await expect(support.getByRole('button', { name: 'Laboratório', exact: true })).toBeVisible();
  } finally {
    await other.close();
    folder.remove();
  }
});

test('testa o login em um Firebird local com Role, Charset e cliente selecionados', async ({ page }) => {
  test.setTimeout(150_000);
  const port = process.env.E2E_FB_PROBE_PORT;
  test.skip(!port, 'Requer uma instância Firebird de teste em 127.0.0.1.');
  const username = process.env.E2E_FB_PROBE_USER;
  const password = process.env.E2E_FB_PROBE_PASSWORD;
  const database = process.env.E2E_FB_PROBE_DB;
  const role = process.env.E2E_FB_PROBE_ROLE;
  const library = process.env.E2E_FB_PROBE_LIBRARY;
  if (!port || !username || !password || !database || !role || !library) {
    throw new Error('Informe porta, usuário, senha, banco, Role e biblioteca da instância Firebird descartável.');
  }
  const adminPassword = process.env.E2E_ADMIN_PASSWORD!;
  const name = 'Firebird local de teste';
  const client = 'Cliente nativo de teste';
  await loginAndExpectMenu(page, 'Administrator', adminPassword);
  await chooseUserAction(page, 'Configurações');
  await page.getByRole('tab', { name: 'Explorador de bancos', exact: true }).click();
  const config = page.getByRole('tabpanel', { name: 'Explorador de bancos', exact: true });
  const browse = config.getByRole('switch', { name: 'Permitir navegar pelas pastas do servidor' });
  const confirmation = passwordConfirmation(page, 'administrator');
  if (await browse.isChecked()) {
    await browse.click();
    await config.getByRole('button', { name: 'Salvar navegação por pastas', exact: true }).click();
    await confirmation.confirm(adminPassword);
  }
  await config.getByRole('button', { name: 'Adicionar cliente', exact: true }).click();
  await config.getByLabel('Nome do cliente', { exact: true }).last().fill(client);
  await config.getByLabel('Caminho da biblioteca', { exact: true }).last().fill(library);
  await config.getByRole('button', { name: 'Salvar clientes Firebird', exact: true }).click();
  await confirmation.confirm(adminPassword);

  await enterExplorer(page);
  await page.getByRole('button', { name: 'Registrar banco', exact: true }).click();
  const form = page.getByRole('dialog', { name: 'Registrar banco', exact: true });
  await form.getByLabel('Nome da conexão', { exact: true }).fill(name);
  await form.getByLabel('Servidor Firebird', { exact: true }).fill('127.0.0.1');
  await form.getByLabel('Porta', { exact: true }).fill(port);
  await form.getByLabel('Caminho ou alias do banco', { exact: true }).fill(database);
  await form.getByLabel('Role', { exact: true }).fill(role);
  await form.getByRole('combobox', { name: 'Charset', exact: true }).click();
  await page.getByRole('option', { name: 'WIN1252', exact: true }).click();
  await form.getByRole('combobox', { name: 'Cliente Firebird', exact: true }).click();
  await page.getByRole('option', { name: client, exact: true }).click();
  const draftSuccess = page.getByRole('alert').filter({ hasText: 'Conexão testada com sucesso.' });
  const draftUser = form.getByLabel('Usuário Firebird', { exact: true });
  const draftPassword = form.getByLabel('Senha Firebird', { exact: true });
  await draftUser.fill(username);
  await draftPassword.fill(password);
  await form.getByRole('button', { name: 'Testar conexão', exact: true }).click();
  await expect(draftSuccess).toBeVisible({ timeout: 30_000 });
  await expect(form).toBeVisible();
  await expect(page.getByTestId('tree-connection').getByRole('button', { name, exact: true })).toHaveCount(0);
  await draftPassword.clear();
  await draftUser.clear();
  await form.getByRole('button', { name: 'Salvar conexão', exact: true }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Detalhes da conexão' }).getByText('WIN1252', { exact: true })).toBeVisible();

  await chooseConnectionAction(page, name, 'Testar conexão');
  const temporary = page.getByRole('dialog', { name: 'Testar conexão', exact: true });
  const tryConnection = temporary.getByRole('button', { name: 'Testar conexão', exact: true });
  const tempPassword = temporary.getByLabel('Senha Firebird', { exact: true });
  await temporary.getByLabel('Usuário Firebird', { exact: true }).fill(username);
  await tempPassword.fill(randomUUID());
  await tryConnection.click();
  await expect(page.getByRole('alert').filter({ hasText: 'O Firebird recusou a autenticação.' })).toBeVisible({ timeout: 30_000 });
  await tempPassword.fill(password);
  await tryConnection.click();
  const success = page.getByRole('alert').filter({ hasText: `Conexão “${name}” testada com sucesso.` });
  await expect(success).toBeVisible({ timeout: 30_000 });
  await expect(temporary).toHaveCount(0);

  await chooseConnectionAction(page, name, 'Minhas credenciais');
  const saved = page.getByRole('dialog', { name: 'Minhas credenciais', exact: true });
  await expect(saved.getByLabel('Usuário Firebird', { exact: true })).toHaveValue('');
  await saved.getByLabel('Usuário Firebird', { exact: true }).fill(username);
  await saved.getByLabel('Senha Firebird', { exact: true }).fill(password);
  await saved.getByRole('button', { name: 'Salvar credenciais', exact: true }).click();
  await expect(saved).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('tree-connection').getByRole('button', { name, exact: true })).toBeVisible();
  await chooseConnectionAction(page, name, 'Testar conexão');
  await expect(success).toBeVisible({ timeout: 30_000 });
  await expect(temporary).toHaveCount(0);
  await chooseConnectionAction(page, name, 'Editar registro');
  const edit = page.getByRole('dialog', { name: 'Editar registro', exact: true });
  const savedPassword = edit.getByLabel('Senha Firebird', { exact: true });
  await expect(savedPassword).toHaveValue('');
  await expect(draftSuccess).toBeHidden();
  await edit.getByRole('button', { name: 'Testar conexão', exact: true }).click();
  await expect(draftSuccess).toBeVisible({ timeout: 30_000 });
  await expect(savedPassword).toHaveValue('');
  await edit.getByRole('button', { name: 'Cancelar', exact: true }).click();
});
