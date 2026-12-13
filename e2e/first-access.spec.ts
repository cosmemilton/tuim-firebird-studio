import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { chooseUserAction, openUserMenu } from './support/user-menu';
import { submitLocalLogin } from './support/local-login';

async function activateAccount(page: Page, name: string, password: string) {
  await page.getByLabel('Nome', { exact: true }).fill(name);
  await page.getByLabel('Crie sua senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Ativar conta', exact: true }).click();
}

test('Administrator convida uma pessoa, que ativa o acesso uma única vez e entra como suporte', async ({
  page,
  context,
  browser,
  baseURL,
}) => {
  const adminPassword = process.env.E2E_ADMIN_PASSWORD;
  if (!adminPassword || !baseURL) throw new Error('O teste requer E2E_ADMIN_PASSWORD e baseURL.');
  const origin = new URL(baseURL).origin;
  const supportEmail = `suporte-${randomUUID()}@example.test`;
  const supportPassword = `Teste-${randomUUID()}`;
  const support = await browser.newContext({ baseURL });

  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
    await submitLocalLogin(page, 'Administrator', `Incorreta-${randomUUID()}`);
    await expect(page.getByText('Usuário ou senha inválidos.', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/login$/);

    await submitLocalLogin(page, 'Administrator', adminPassword);
    await expect(page.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    await expect(page).toHaveURL(new URL('/', origin).href);
    await chooseUserAction(page, 'Convites de acesso');
    await expect(page).toHaveURL(new URL('/convites', origin).href);
    await expect(page.getByRole('heading', { name: 'Convites de acesso' })).toBeVisible();
    if (process.env.E2E_PREVIEW_FILE) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.getByText('Usuário ou senha inválidos.', { exact: true }).waitFor({ state: 'hidden' });
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.screenshot({ path: process.env.E2E_PREVIEW_FILE, animations: 'disabled', fullPage: true });
    }
    const history = page.getByRole('region', { name: 'Histórico de convites' });
    const add = history.getByRole('button', { name: 'Novo convite', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Novo convite', exact: true });
    const recipient = dialog.getByRole('textbox', { name: 'E-mail da pessoa', exact: true });
    const generate = dialog.getByRole('button', { name: 'Gerar convite', exact: true });
    await add.hover();
    await expect(history.getByRole('tooltip')).toHaveText('Novo convite');
    await add.press('Enter');
    await expect(recipient).toBeFocused();
    await recipient.press('Shift+Tab');
    await expect(generate).toBeFocused();
    await generate.press('Tab');
    await expect(recipient).toBeFocused();
    await recipient.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(add).toBeFocused();

    await add.click();
    await recipient.fill(supportEmail);
    await generate.click();
    await expect(dialog).toHaveCount(0);
    const linkField = page.getByLabel('Link do convite', { exact: true });
    await expect(linkField).toHaveValue(/\/convite#[a-zA-Z0-9_-]{43}$/);
    const invitation = await linkField.inputValue();
    expect(new URL(invitation).origin).toBe(origin);

    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    await page.getByRole('button', { name: 'Copiar link', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Copiar novamente' })).toBeVisible();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toBe(invitation);

    const invited = await support.newPage();
    const [navigation] = await Promise.all([
      invited.waitForRequest((request) => request.isNavigationRequest() && request.frame() === invited.mainFrame()),
      invited.goto(copied),
    ]);
    const navigationUrl = new URL(navigation.url());
    expect(navigationUrl.pathname).toBe('/convite');
    expect(navigationUrl.search).toBe('');
    expect(navigationUrl.hash).toBe('');
    await expect(invited).toHaveURL(new URL('/convite', origin).href);
    await expect(invited.getByRole('heading', { name: 'Ativar minha conta' })).toBeVisible();
    await activateAccount(invited, 'Pessoa de suporte', supportPassword);
    await expect(invited.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();

    await invited.goto(copied);
    await activateAccount(invited, 'Outra pessoa', `Teste-${randomUUID()}`);
    await expect(invited.getByText(/Este convite é inválido, expirou ou já foi utilizado/)).toBeVisible();
    await invited.getByRole('link', { name: 'Voltar para entrar' }).click();

    await submitLocalLogin(invited, supportEmail, supportPassword);
    await expect(invited.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    await openUserMenu(invited);
    await expect(invited.getByRole('link', { name: 'Convites de acesso' })).toHaveCount(0);
    await invited.keyboard.press('Escape');
    await invited.goto('/convites');
    await expect(invited).toHaveURL(new URL('/', origin).href);
    await expect(invited.getByRole('heading', { name: 'Histórico de convites' })).toHaveCount(0);
    await expect(invited.getByRole('button', { name: 'Novo convite', exact: true })).toHaveCount(0);
    await chooseUserAction(invited, 'Sair');
    await expect(invited.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
    await invited.goto('/');
    await expect(invited).toHaveURL(/\/login$/);

    await page.reload();
    const invitedRow = page.getByRole('listitem').filter({ hasText: supportEmail });
    await expect(invitedRow).toContainText('Utilizado');

    const revokedEmail = `revogado-${randomUUID()}@example.test`;
    const revokedPassword = `Teste-${randomUUID()}`;
    await add.click();
    await recipient.fill(revokedEmail);
    await generate.click();
    await expect(linkField).toHaveValue(/\/convite#[a-zA-Z0-9_-]{43}$/);
    const revokedLink = await linkField.inputValue();
    const revokedRow = page.getByRole('listitem').filter({ hasText: revokedEmail });
    await expect(revokedRow).toContainText('Pendente');
    await revokedRow.getByRole('button', { name: `Revogar convite de ${revokedEmail}`, exact: true }).click();
    await expect(revokedRow).toContainText('Revogado');
    await expect(linkField).toHaveCount(0);

    await invited.goto(revokedLink);
    await activateAccount(invited, 'Pessoa sem acesso', revokedPassword);
    await expect(invited.getByText(/Este convite é inválido, expirou ou já foi utilizado/)).toBeVisible();
    await invited.getByRole('link', { name: 'Voltar para entrar' }).click();
    await submitLocalLogin(invited, revokedEmail, revokedPassword);
    await expect(invited.getByText('Usuário ou senha inválidos.', { exact: true })).toBeVisible();
    await expect(invited).toHaveURL(/\/login$/);
  } finally {
    await support.close();
  }
});
