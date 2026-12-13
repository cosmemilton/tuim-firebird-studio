import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { chooseGoogleAccount } from './google-provider-fixture';
import { passwordConfirmation } from './support/password-confirmation';
import { authenticatorCode } from './totp';
import { chooseUserAction } from './support/user-menu';
import { login } from './support/local-login';

test.use({ actionTimeout: 15_000, navigationTimeout: 25_000 });

async function signOut(page: Page) {
  await chooseUserAction(page, 'Sair');
  await expect(page.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
}

async function googleLogin(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google', exact: true }).click();
}

async function enroll(page: Page, password: string) {
  const personalMfa = page.getByRole('switch', { name: 'MFA da minha conta', exact: true });
  await expect(personalMfa).not.toBeChecked();
  await personalMfa.click();
  await passwordConfirmation(page, 'account').confirm(password);
  const key = await page.getByLabel('Chave de configuração').inputValue();
  await page.getByLabel('Código do autenticador').fill(authenticatorCode(key));
  await page.getByRole('dialog', { name: 'Configurar autenticador', exact: true })
    .getByRole('button', { name: 'Confirmar', exact: true }).click();
  const backup = page.getByRole('list', { name: 'Códigos de recuperação' }).getByRole('listitem').first();
  await expect(backup).toBeVisible();
  const code = (await backup.innerText()).trim();
  await page.getByRole('button', { name: 'Já guardei os códigos' }).click();
  await expect(personalMfa).toBeChecked();
  return code;
}

async function useRecoveryCode(page: Page, code: string) {
  await expect(page.getByRole('heading', { name: 'Verificar identidade' })).toBeVisible();
  await page.getByRole('link', { name: 'Usar código de recuperação' }).click();
  await page.getByLabel('Código de recuperação', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Verificar e entrar' }).click();
}

test('Google respeita a autorização do console, a vinculação explícita e o MFA local', async ({ page: admin, browser, baseURL }) => {
  test.setTimeout(180_000);
  const password = process.env.E2E_ADMIN_PASSWORD;
  if (!password || !baseURL) throw new Error('O teste requer E2E_ADMIN_PASSWORD e baseURL.');
  const supportContext = await browser.newContext({ baseURL });
  const support = await supportContext.newPage();
  const invitedIdentity = { sub: randomUUID(), email: `firebird.qa.${randomUUID().replaceAll('-', '')}@gmail.com` };
  const adminIdentity = { sub: randomUUID(), email: `administracao-${randomUUID()}@example.test` };
  const supportPassword = `Suporte-${randomUUID()}`;
  const settings = admin.getByRole('region', { name: 'Configuração do Google' });
  const settingsTab = admin.getByRole('tab', { name: 'Configuração do Google', exact: true });
  const accountTab = admin.getByRole('tab', { name: 'Conta Google', exact: true });
  const settingsConfirmation = passwordConfirmation(admin, 'administrator');
  const googleSwitch = settings.getByRole('switch', { name: 'Permitir login com Google', exact: true });
  const redirect = settings.getByLabel('URI de redirecionamento');
  const clientIdField = settings.getByLabel('Client ID do Google');
  const secret = settings.getByLabel('Client secret do Google');
  const saveSettings = settings.getByRole('button', { name: 'Salvar configuração do Google', exact: true });
  const googleSignIn = support.getByRole('button', { name: 'Entrar com Google', exact: true });
  let adminRecoveryCode = '';

  async function expectSettings(enabled: boolean) {
    await expect(googleSwitch).toBeChecked({ checked: enabled });
    await expect(googleSwitch).toBeEnabled();
    await expect(redirect).toHaveJSProperty('readOnly', true);
    for (const field of [redirect, clientIdField, secret]) {
      await expect(field).toBeVisible();
      await expect(field).toBeEnabled({ enabled });
    }
    await expect(saveSettings).toBeVisible();
    await expect(saveSettings).toBeEnabled();
    await expect(settings.getByLabel('Senha atual do Administrator', { exact: true })).toHaveCount(0);
  }

  async function expectEmptySecret() {
    await expect.poll(async () => (await secret.inputValue()).length).toBe(0);
  }

  try {
    await chooseGoogleAccount(supportContext, invitedIdentity);
    await chooseGoogleAccount(admin.context(), adminIdentity);

    await test.step('o provedor começa desligado e a ativação exige confirmação do Administrator', async () => {
      await support.goto('/login');
      await expect(support.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
      await expect(googleSignIn).toHaveCount(0);
      await login(admin, 'Administrator', password);
      await chooseUserAction(admin, 'Segurança da conta');
      const authenticatorTab = admin.getByRole('tab', { name: 'Autenticador' });
      await expect(authenticatorTab).toHaveAttribute('aria-selected', 'true');
      await authenticatorTab.focus();
      await authenticatorTab.press('End');
      await expect(settingsTab).toBeFocused();
      await expect(admin.getByRole('tabpanel', { name: 'Configuração do Google' })).toBeVisible();
      await expect(settings.locator('button:visible, input:visible').first()).toHaveAccessibleName('Permitir login com Google');
      await expectSettings(false);
      await expect(redirect).toHaveValue(new URL('/login/google/callback', baseURL).href);
      await googleSwitch.click();
      await expectSettings(true);
      const clientId = `${randomUUID()}.apps.googleusercontent.com`;
      await clientIdField.fill(clientId);
      await expect(secret).toHaveAttribute('type', 'password');
      await secret.fill(`teste-${randomUUID()}`);
      const draftSecret = await secret.inputValue();
      expect(draftSecret.length).toBeGreaterThan(0);
      await expect(settings.getByLabel('Senha do Administrator para configurar o Google')).toHaveCount(0);
      await saveSettings.click();
      await settingsConfirmation.rejectInvalid();
      await settingsConfirmation.cancel();
      await expectSettings(true);
      await expect(clientIdField).toHaveValue(clientId);
      expect(await secret.inputValue() === draftSecret).toBe(true);
      await support.reload();
      await expect(googleSignIn).toHaveCount(0);
      await saveSettings.click();
      await settingsConfirmation.confirm(password);
      await expect(settings.getByText('Deixe em branco para manter o segredo cadastrado.')).toBeVisible();
      await expectEmptySecret();
      await support.reload();
      await expect(googleSignIn).toBeVisible();
      await admin.reload();
      await settingsTab.click();
      await expectSettings(true);
      await expect(clientIdField).toHaveValue(clientId);
      await expectEmptySecret();

      await test.step('desligar ignora o rascunho e reativar reutiliza a configuração salva', async () => {
        await clientIdField.fill('draft-' + clientId);
        await secret.fill(randomUUID());
        await googleSwitch.click();
        await expectSettings(false);
        await saveSettings.click();
        await settingsConfirmation.confirm(password);
        await support.reload();
        await expect(googleSignIn).toHaveCount(0);
        await admin.reload();
        await settingsTab.click();
        await expectSettings(false);
        await expect(clientIdField).toHaveValue(clientId);
        await expectEmptySecret();
        await googleSwitch.click();
        await expectSettings(true);
        await expect(clientIdField).toHaveValue(clientId);
        await expectEmptySecret();
        await saveSettings.click();
        await settingsConfirmation.confirm(password);
        await expectEmptySecret();
        await support.reload();
        await expect(googleSignIn).toBeVisible();
      });
      await accountTab.click();
      await expect(admin.getByRole('heading', { name: 'Conta Google', exact: true })).toBeVisible();
    });

    await test.step('o navegador pode selecionar o método do desafio antes de carregar o JavaScript', async () => {
      const staticContext = await browser.newContext({ baseURL, javaScriptEnabled: false });
      try {
        const initialPage = await staticContext.newPage();
        await initialPage.goto('/login');
        await expect(initialPage.getByRole('button', { name: 'Entrar com Google' })).toBeDisabled();
        await initialPage.goto('/login/verificar');
        await expect(initialPage.getByLabel('Código do autenticador')).toBeVisible();
        await initialPage.getByRole('link', { name: 'Usar código de recuperação' }).click();
        await expect(initialPage.getByLabel('Código de recuperação', { exact: true })).toBeVisible();
        await initialPage.getByRole('link', { name: 'Usar aplicativo autenticador' }).click();
        await expect(initialPage.getByLabel('Código do autenticador')).toBeVisible();
      } finally {
        await staticContext.close();
      }
    });

    await test.step('uma identidade Google só entra como suporte após a ativação do convite', async () => {
      await googleLogin(support);
      const denied = support.getByText('Não foi possível entrar com o Google. Use sua senha local ou tente novamente.', { exact: true });
      await expect(denied).toBeVisible();
      await expect(support).toHaveURL(new URL('/login', baseURL).href);
      await admin.goto('/convites');
      await admin.getByRole('button', { name: 'Novo convite', exact: true }).click();
      await admin.getByLabel('E-mail da pessoa').fill(invitedIdentity.email);
      await admin.getByRole('button', { name: 'Gerar convite' }).click();
      const invite = await admin.getByRole('textbox', { name: 'Link do convite', exact: true }).inputValue();
      await googleLogin(support);
      await expect(denied).toBeVisible();
      await support.goto(invite);
      await support.getByLabel('Nome', { exact: true }).fill('Suporte Google');
      await support.getByLabel('Crie sua senha').fill(supportPassword);
      await support.getByRole('button', { name: 'Ativar conta' }).click();
      await expect(support.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
      await googleLogin(support);
      await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
      await expect(support.getByRole('button', { name: 'Novo convite', exact: true })).toHaveCount(0);
      await chooseUserAction(support, 'Segurança da conta');
      await support.getByRole('tab', { name: 'Conta Google', exact: true }).click();
      await expect(support.getByRole('region', { name: 'Conta Google' }).getByText(invitedIdentity.email)).toBeVisible();
      await expect(support.getByRole('region', { name: 'Configuração do Google' })).toHaveCount(0);
      await signOut(support);
    });

    await test.step('o Administrator vincula um e-mail de terceiro com a senha local e entra com a identidade vinculada', async () => {
      await chooseUserAction(admin, 'Segurança da conta');
      await accountTab.click();
      const account = admin.getByRole('region', { name: 'Conta Google' });
      const linkConfirmation = passwordConfirmation(admin, 'account');
      await expect(account.getByLabel('Senha local para vincular')).toHaveCount(0);
      await account.getByRole('button', { name: 'Vincular conta Google' }).click();
      await linkConfirmation.rejectInvalid();
      await linkConfirmation.confirm(password);
      await expect(account.getByText(adminIdentity.email, { exact: true })).toBeVisible();
      await expect(accountTab).toHaveAttribute('aria-selected', 'true');
      await expect(admin).toHaveURL(new URL('/seguranca', baseURL).href);
      await signOut(admin);
      await googleLogin(admin);
      await expect(admin.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    });

    await test.step('o Google encaminha usuários para o cadastro obrigatório e exige o segundo fator local nos próximos logins', async () => {
      await chooseUserAction(admin, 'Segurança da conta');
      adminRecoveryCode = await enroll(admin, password);
      await admin.getByRole('tab', { name: 'Política de MFA' }).click();
      const policy = admin.getByRole('switch', { name: 'Exigir MFA dos usuários', exact: true });
      await expect(policy).not.toBeChecked();
      await policy.click();
      await settingsConfirmation.confirm(password);
      await expect(policy).toBeChecked();
      await googleLogin(support);
      await expect(support).toHaveURL(new URL('/seguranca', baseURL).href);
      await expect(support.getByText('O Administrator exige MFA para acessar o console.', { exact: false })).toBeVisible();
      await expect(support.getByRole('heading', { name: 'Conta Google' })).toHaveCount(0);
      const supportRecoveryCode = await enroll(support, supportPassword);
      await signOut(support);
      await googleLogin(support);
      await expect(support).toHaveURL(new URL('/login/verificar', baseURL).href);
      await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toHaveCount(0);
      await useRecoveryCode(support, supportRecoveryCode);
      await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    });

    await test.step('desligar o Google preserva o login local com senha e MFA', async () => {
      await settingsTab.click();
      await googleSwitch.click();
      await saveSettings.click();
      await settingsConfirmation.confirm(password);
      await accountTab.click();
      await expect(admin.getByText('O login com Google está desativado nesta instalação.', { exact: false })).toBeVisible();
      await signOut(admin);
      await expect(admin.getByRole('button', { name: 'Entrar com Google' })).toHaveCount(0);
      await login(admin, 'Administrator', password);
      await useRecoveryCode(admin, adminRecoveryCode);
      await expect(admin.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    });
  } finally {
    await supportContext.close();
  }
});
