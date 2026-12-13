import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { passwordConfirmation } from './support/password-confirmation';
import { startInvitationRelay, waitForInvitationEmail } from './support/smtp-relay';
import { chooseUserAction, expectCurrentUserLink, openUserMenu } from './support/user-menu';
import { login } from './support/local-login';

test.use({ actionTimeout: 15_000, navigationTimeout: 25_000 });

let stopRelay: (() => Promise<void>) | undefined;
test.beforeAll(async () => { stopRelay = await startInvitationRelay(); });
test.afterAll(async () => { await stopRelay?.(); });

const historyTitle = 'Histórico de e-mail';
const historyPath = '/historico-email';
const historyTable = (page: Page) => page.getByRole('table', { name: 'Tentativas de envio', exact: true });

async function expectHistoryUnavailable(page: Page) {
  const trigger = await openUserMenu(page);
  await expect(page.getByRole('link', { name: historyTitle, exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();

  // Use a new tab in the same session to exercise the route independently of the menu.
  const direct = await page.context().newPage();
  try {
    const response = await direct.goto(historyPath);
    expect(response?.status()).toBe(404);
    await expect(direct.getByRole('heading', { name: historyTitle, exact: true })).toHaveCount(0);
    await expect(historyTable(direct)).toHaveCount(0);
    await expect(direct.getByText('Recuperação de senha', { exact: true })).toHaveCount(0);
  } finally {
    await direct.close();
  }
}

async function openHistory(page: Page) {
  await chooseUserAction(page, historyTitle);
  await expect(page).toHaveURL(new URL(historyPath, page.url()).href);
  await expectCurrentUserLink(page, historyTitle);
  await expect(historyTable(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const recipients = historyTable(page).getByRole('row').getByRole('cell').filter({ hasText: '@' });
  expect(await recipients.count()).toBeGreaterThan(0);
  for (const value of await recipients.allTextContents()) expect(/^.•••@.•••\./.test(value)).toBe(true);
  const directory = process.env.E2E_SETTINGS_EVIDENCE;
  if (directory) {
    await expect(page.getByText('Configuração de e-mail salva.', { exact: true }).first()).toBeHidden();
    const original = await page.locator('html').getAttribute('data-theme');
    for (const theme of ['cm-green', 'cm-dark']) {
      await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
      const file = `Historico-${page.viewportSize()?.width}-${theme}.png`;
      await page.getByRole('main').screenshot({ path: join(directory, file), animations: 'disabled' });
    }
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, original ?? 'cm-green');
  }
}

async function activate(page: Page, link: string, password: string) {
  await page.goto(link);
  await page.getByLabel('Nome', { exact: true }).fill('Suporte SMTP');
  await page.getByLabel('Crie sua senha').fill(password);
  await page.getByRole('button', { name: 'Ativar conta' }).click();
  await expect(page.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
}

async function copyLink(page: Page) {
  await page.bringToFront();
  const field = page.getByLabel('Link do convite', { exact: true });
  await expect(field).toHaveValue(/\/convite#[A-Za-z0-9_-]{43}$/);
  const link = await field.inputValue();
  await page.getByRole('button', { name: 'Copiar link', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Copiar novamente' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(link);
  return link;
}

test('o Administrator envia convites por SMTP e pode copiar um link funcional mesmo se a entrega falhar', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(210_000);
  const password = process.env.E2E_ADMIN_PASSWORD;
  const port = process.env.E2E_SMTP_PORT;
  if (!password || !baseURL || !port) throw new Error('Credencial, URL ou porta do relay de testes ausente.');
  const origin = new URL(baseURL).origin;
  const pendingEmail = `manual-${randomUUID()}@equipe.test`;
  const deliveredEmail = `convite-${randomUUID()}@equipe.test`;
  const rejectedEmail = `falha-${randomUUID()}@recusado.test`;
  const sender = 'console@equipe.test';
  const supportPassword = `Teste-${randomUUID()}`;
  const supportContext = await browser.newContext({ baseURL });
  const support = await supportContext.newPage();
  const add = page.getByRole('button', { name: 'Novo convite', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Novo convite', exact: true });
  const recipient = dialog.getByRole('textbox', { name: 'E-mail da pessoa', exact: true });
  const mailTab = page.getByRole('tab', { name: 'Envio de e-mail', exact: true });
  const panel = page.getByRole('tabpanel', { name: 'Envio de e-mail', exact: true });
  const allow = panel.getByRole('switch', { name: 'Permitir envio de e-mails do console', exact: true });
  const confirmation = passwordConfirmation(page, 'administrator');
  const save = panel.getByRole('button', { name: 'Salvar configuração de e-mail', exact: true });
  const rejectedRow = page.getByRole('listitem').filter({ hasText: rejectedEmail });
  let firstLink = '';
  let fallback = '';
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.goto('/login');
    await expect(page.getByRole('link', { name: 'Esqueci a senha', exact:true })).toHaveCount(0);
    await page.goto('/login/recuperar');
    await expect(page).toHaveURL(new URL('/login', origin).href);
    await login(page, 'Administrator', password);
    await chooseUserAction(page, 'Convites de acesso');
    await expect(page.getByRole('heading', { name: 'Convites de acesso' })).toBeVisible();
    await expectHistoryUnavailable(page);
    await test.step('sem configuração, um link pode ser criado e copiado para entrega privada', async () => {
      await add.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('switch', { name: 'Enviar por e-mail' })).toHaveCount(0);
      await recipient.fill(pendingEmail);
      await dialog.getByRole('button', { name: 'Gerar convite', exact: true }).click();
      firstLink = await copyLink(page);
      expect(new URL(firstLink).origin).toBe(origin);
      await page.reload();
      const linkField = page.getByLabel('Link do convite', { exact: true });
      const pendingCopy = page.getByRole('button', { name: `Copiar link do convite de ${pendingEmail}`, exact: true });
      await expect(linkField).toHaveCount(0);
      await pendingCopy.click();
      await expect(page.getByRole('button', { name: 'Copiar novamente' })).toBeVisible();
      await expect(linkField).toHaveValue(/\/convite#[A-Za-z0-9_-]{43}$/);
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(await linkField.inputValue());

      await page.reload();
      await page.evaluate(() => {
        Object.defineProperty(navigator.clipboard, 'writeText', {
          configurable: true, value: () => Promise.reject(new DOMException('Clipboard unavailable', 'NotAllowedError')),
        });
      });
      await pendingCopy.click();
      await expect(linkField).toBeFocused();
      expect(await linkField.evaluate(field => field instanceof HTMLInputElement && field.selectionStart === 0 && field.selectionEnd === field.value.length)).toBe(true);
      await page.reload();
    });

    await test.step('o administrador configura as credenciais opcionais e ativa um relay local sem autenticação', async () => {
      await page.getByRole('link', { name: 'Configurar e-mail', exact: true }).click();
      await expect(page).toHaveURL(new URL('/configuracoes', origin).href);
      await expect(mailTab).toHaveAttribute('aria-selected', 'true');
      await chooseUserAction(page, 'Convites de acesso');
      await expectCurrentUserLink(page, 'Convites de acesso');
      await chooseUserAction(page, 'Configurações');
      await expectCurrentUserLink(page, 'Configurações');
      await expect(page.getByRole('heading', { name: 'Configurações', level: 1, exact: true })).toBeVisible();
      await expect(page.getByRole('tablist', { name: 'Configurações' })).toBeVisible();
      await mailTab.click();
      await expect(page.getByRole('tab', { name: historyTitle, exact: true })).toHaveCount(0);
      const server = panel.getByRole('textbox', { name: 'Servidor SMTP', exact: true });
      const mode = panel.getByRole('combobox', { name: 'Segurança da conexão' });
      const smtpPort = panel.getByRole('spinbutton', { name: 'Porta' });
      const authenticate = panel.getByRole('switch', { name: 'Autenticar no servidor SMTP', exact: true });
      const username = panel.getByLabel('Usuário SMTP');
      const credential = panel.getByLabel('Senha SMTP', { exact: true });
      const senderName = panel.getByLabel('Nome do remetente');
      const senderEmail = panel.getByLabel('E-mail do remetente');
      const savedPassword = panel.getByText('Deixe em branco para manter a senha cadastrada.');

      async function expectSecureSettings(enabled: boolean) {
        await expect(allow).toBeChecked({ checked: enabled });
        await expect(allow).toBeEnabled();
        for (const field of [server, mode, smtpPort, authenticate, senderName, senderEmail]) {
          await expect(field).toBeVisible();
          await expect(field).toBeEnabled({ enabled });
        }
        await expect(save).toBeVisible();
        await expect(save).toBeEnabled();
        await expect(panel.getByLabel('Senha atual do Administrator', { exact: true })).toHaveCount(0);
      }

      async function expectStoredCredentials(enabled: boolean) {
        await expectSecureSettings(enabled);
        await expect(authenticate).toBeChecked();
        await expect(username).toBeEnabled({ enabled });
        await expect(credential).toBeEnabled({ enabled });
        if (enabled) await expect(savedPassword).toBeVisible();
        expect((await credential.inputValue()).length).toBe(0);
      }

      await expect(panel).toBeVisible();
      await expect(panel.locator('form button:visible, form input:visible').first())
        .toHaveAccessibleName('Permitir envio de e-mails do console');
      await expectSecureSettings(false);
      await page.setViewportSize({ width: 390, height: 844 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const appearanceTab = page.getByRole('tab', { name: 'Aparência', exact: true });
      await appearanceTab.click();
      await page.getByRole('button', { name: 'Usar tema escuro' }).click();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
      await mailTab.click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      await save.click();
      const current = page.getByLabel('Senha atual do Administrator', { exact: true });
      await expect(current).toBeFocused();
      await expect(page.getByRole('dialog')).toBeInViewport({ ratio: 0.99 });
      if (process.env.E2E_SECURITY_EVIDENCE) {
        await page.screenshot({
          path: join(process.env.E2E_SECURITY_EVIDENCE, 'smtp-celular-escuro.png'),
          animations: 'disabled', mask: [current], maskColor: '#476968',
        });
      }
      await page.keyboard.press('Escape');
      await expect(current).toHaveCount(0);
      await expect(save).toBeFocused();
      await appearanceTab.click();
      await page.getByRole('button', { name: 'Usar tema claro' }).click();
      await mailTab.click();
      await page.setViewportSize({ width: 1280, height: 800 });
      await expect(page.getByLabel('Senha atual do Administrator', { exact: true })).toHaveCount(0);
      await expectSecureSettings(false);
      await allow.click();
      await expectSecureSettings(true);
      await server.fill('127.0.0.1');
      await authenticate.click();
      await username.fill('relay-test');
      await expect(credential).toHaveAttribute('type', 'password');
      await credential.fill(`smtp-${randomUUID()}`);
      await senderName.fill('Firebird Suporte');
      await senderEmail.fill(sender);
      const draftCredential = await credential.inputValue();
      expect(draftCredential.length).toBeGreaterThan(0);
      await save.click();
      await confirmation.rejectInvalid();
      await confirmation.cancel();
      expect(await credential.inputValue() === draftCredential).toBe(true);
      await expect(savedPassword).toHaveCount(0);
      await save.click();
      await confirmation.confirm(password);
      await expect(savedPassword).toBeVisible();
      await page.reload();
      await expectStoredCredentials(true);

      await test.step('desligar descarta o rascunho e reativar reutiliza a senha SMTP sem exibi-la', async () => {
        const savedUser = await username.inputValue();
        expect(savedUser.length).toBeGreaterThan(0);
        await username.fill('rascunho-' + randomUUID());
        await credential.fill(randomUUID());
        await senderEmail.fill('rascunho-incompleto');
        await server.fill('alterado.example.test');
        await smtpPort.fill('');
        await allow.click();
        await expectSecureSettings(false);
        await expect(username).toBeDisabled();
        await expect(credential).toBeDisabled();
        await save.click();
        await confirmation.confirm(password);
        await expect(panel.getByText('Envio de e-mails desativado.', { exact: true })).toBeVisible();
        await page.reload();
        await expectStoredCredentials(false);
        await expect(server).toHaveValue('127.0.0.1');
        await expect(smtpPort).not.toHaveValue('');
        expect(await username.inputValue() === savedUser).toBe(true);
        await expect(senderEmail).toHaveValue(sender);

        await allow.click();
        await expectStoredCredentials(true);
        await save.click();
        await confirmation.confirm(password);
        await expect(panel.getByText('Envio de e-mails ativado.', { exact: true })).toBeVisible();
        await page.reload();
        await expectStoredCredentials(true);
      });

      await mode.click();
      await page.getByRole('option', { name: 'Sem TLS', exact: true }).click();
      await expect(credential).toHaveCount(0);
      await smtpPort.fill(port);
      await save.click();
      await confirmation.confirm(password);
      await expect(page.getByText('Envio de e-mails ativado.', { exact: true })).toBeVisible();
      await chooseUserAction(page, 'Convites de acesso');
      await expectHistoryUnavailable(page);
    });

    await test.step('uma rejeição isolada mantém o convite pendente e não libera o histórico', async () => {
      await add.click();
      await recipient.fill(rejectedEmail);
      await dialog.getByRole('button', { name: 'Gerar e enviar convite', exact: true }).click();
      await expect(page.getByText('Não foi possível confirmar o envio por e-mail. Copie o link ou tente novamente.')).toBeVisible();
      await expect(rejectedRow).toContainText('Pendente');
      await expect(rejectedRow).not.toContainText('Envio aceito em');
      fallback = await copyLink(page);
      await page.reload();
      await expectHistoryUnavailable(page);
    });

    await test.step('o primeiro convite aceito pelo SMTP libera o histórico e preserva o link anterior', async () => {
      const row = page.getByRole('listitem').filter({ hasText: pendingEmail });
      await row.getByRole('button', { name: `Enviar convite por e-mail para ${pendingEmail}`, exact: true }).click();
      const message = await waitForInvitationEmail(pendingEmail);
      expect(message.from).toBe(sender);
      expect(message.recipient).toBe(pendingEmail);
      expect(message.subject).toBe('Convite de acesso ao Tuim Firebird Studio');
      await expect(row).toContainText('Envio aceito em');
      await openHistory(page);
      await chooseUserAction(page, 'Convites de acesso');
      await activate(support, firstLink, supportPassword);
    });

    await test.step('quem recebe o novo convite por e-mail ativa uma conta de suporte sem acesso ao SMTP', async () => {
      await add.click();
      await recipient.fill(deliveredEmail);
      await dialog.getByRole('button', { name: 'Gerar e enviar convite', exact: true }).click();
      const message = await waitForInvitationEmail(deliveredEmail);
      expect(message.from).toBe(sender);
      expect(new URL(message.link).origin).toBe(origin);
      const manualLink = page.getByRole('textbox', { name: 'Link do convite', exact: true });
      await expect(manualLink).toHaveValue(/\/convite#[A-Za-z0-9_-]{43}$/);
      expect(await manualLink.inputValue()).not.toBe(message.link);
      await activate(support, message.link, supportPassword);
      await login(support, deliveredEmail, supportPassword);
      await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
      await expect(support.getByRole('link', { name: 'Configurar e-mail' })).toHaveCount(0);
      await expectHistoryUnavailable(support);
      await chooseUserAction(support, 'Configurações');
      await expect(support).toHaveURL(new URL('/configuracoes', origin).href);
      await expect(support.getByRole('tab', { name: 'Aparência', exact: true })).toBeVisible();
      await expect(support.getByRole('tab', { name: historyTitle, exact: true })).toHaveCount(0);
      await expect(support.getByRole('tab', { name: 'Envio de e-mail', exact: true })).toHaveCount(0);
      await support.goto('/administracao/email');
      await expect(support).toHaveURL(new URL('/configuracoes', origin).href);
      await expect(support.getByRole('tab', { name: 'Envio de e-mail', exact: true })).toHaveCount(0);
      await expect(support.getByRole('textbox', { name: 'Servidor SMTP' })).toHaveCount(0);
      await chooseUserAction(support, 'Sair');
      await expect(support.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
    });

    await test.step('a recuperação verifica e-mail, mantém o Administrator fora e não revela o conteúdo no histórico', async () => {
      const resetContext = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
      try {
        const resetPage = await resetContext.newPage();
        await resetPage.goto('/login');
        await resetPage.getByRole('link', { name: 'Esqueci a senha', exact: true }).click();
        await expect(resetPage.getByRole('heading', { name: 'Esqueci a senha', exact: true })).toBeVisible();
        await resetPage.getByLabel('E-mail', { exact: true }).fill(deliveredEmail);
        await resetPage.getByRole('button', { name: 'Solicitar recuperação' }).click();
        await expect(resetPage.getByText('Se o e-mail estiver cadastrado e habilitado para recuperação, você receberá um link.')).toBeVisible();
        const link = (await waitForInvitationEmail(deliveredEmail)).link;
        expect(link).toMatch(/\/login\/redefinir#/);
        // Security scanners can open the emailed URL with a plain GET. The fragment is
        // never part of the HTTP request and the subsequent form POST must still work.
        const scanner = await resetPage.request.get(link);
        expect(scanner.status()).toBe(200);
        await resetPage.goto(link);
        const nextPassword = 'Teste-' + randomUUID();
        await resetPage.getByLabel('Nova senha', { exact:true }).fill(nextPassword);
        await resetPage.getByLabel('Confirme a nova senha', { exact:true }).fill(nextPassword);
        await resetPage.getByRole('button', { name: 'Redefinir minha senha', exact:true }).click();
        await expect(resetPage.getByText('Senha redefinida. Entre novamente para continuar.')).toBeVisible();
        expect(new URL(resetPage.url()).hash).toBe('');
        await resetPage.goto('/login');
        await resetPage.goto(link);
        await resetPage.getByLabel('Nova senha', { exact:true }).fill(nextPassword);
        await resetPage.getByLabel('Confirme a nova senha', { exact:true }).fill(nextPassword);
        await resetPage.getByRole('button', { name: 'Redefinir minha senha', exact:true }).click();
        await expect(resetPage.getByText('Este link é inválido ou expirou. Solicite outro e-mail de recuperação.')).toBeVisible();
        await login(resetPage, deliveredEmail, nextPassword);
        await expect(resetPage.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
      } finally { await resetContext.close(); }
      await openHistory(page);
      const history = historyTable(page);
      await expect(history.getByText('Recuperação de senha', {exact:true})).toBeVisible();
      await expect(history.getByText('Senha alterada', {exact:true})).toBeVisible();
      await expect(history.getByText(deliveredEmail,{exact:true})).toHaveCount(0);
      await page.setViewportSize({width:390,height:844});
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    await test.step('no celular, desligar o SMTP bloqueia o histórico e reativar recupera os eventos', async () => {
      const previous = await page.context().newPage();
      await previous.goto(historyPath);
      await expect(historyTable(previous)).toBeVisible();
      await chooseUserAction(page, 'Configurações');
      await expect(page.getByRole('tab', { name: historyTitle, exact: true })).toHaveCount(0);
      await mailTab.click();
      await expect(allow).toBeChecked();
      await allow.click();
      await save.click();
      await confirmation.confirm(password);
      await expect(panel.getByText('Envio de e-mails desativado.', { exact: true })).toBeVisible();
      await expectHistoryUnavailable(page);
      await previous.getByRole('button', { name: 'Atualizar', exact: true }).click();
      await expect(historyTable(previous)).toHaveCount(0);
      await previous.close();
      await allow.click();
      await save.click();
      await confirmation.confirm(password);
      await expect(panel.getByText('Envio de e-mails ativado.', { exact: true })).toBeVisible();
      await openHistory(page);
      await expect(historyTable(page).getByText('Senha alterada', { exact: true })).toBeVisible();
      await page.setViewportSize({ width: 1280, height: 800 });
      await chooseUserAction(page, 'Convites de acesso');
    });

    await test.step('o convite rejeitado pelo SMTP continua válido pelo link copiado', async () => {
      await expect(rejectedRow).toContainText('Pendente');
      await activate(support, fallback, supportPassword);
      await page.reload();
      await expect(rejectedRow).toContainText('Utilizado');
    });
  } finally {
    await supportContext.close();
  }
});
