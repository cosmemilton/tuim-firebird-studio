import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { submitLocalLogin } from './support/local-login';

test('o menu da conta preserva a ordem, o foco, a navegação e a saída segura', async ({ page }) => {
  await page.goto('/explorador');
  await submitLocalLogin(page, 'Administrator', process.env.E2E_ADMIN_PASSWORD!);
  const header = page.getByRole('banner');
  const home = header.getByRole('link', { name: 'Tuim Firebird Studio — Início', exact: true });
  const trigger = header.getByRole('button', { name: /^Menu do usuário.*Administrator/ });
  const menu = header.getByRole('group', { name: 'Opções da conta' });
  const explorer = header.getByRole('link', { name: 'Explorador de bancos' });
  const invitations = menu.getByRole('link', { name: 'Convites de acesso' });
  const security = menu.getByRole('link', { name: 'Segurança da conta' });
  const settings = menu.getByRole('link', { name: 'Configurações' });
  const logout = menu.getByRole('button', { name: 'Sair', exact: true });
  await expect(trigger).toBeVisible();
  await page.goto('/explorador');
  await expect(page).toHaveURL(/\/$/);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(explorer).toHaveCount(0);
  await expect(home).toHaveAttribute('href', '/');
  await trigger.press('Enter');
  await expect(invitations).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(security).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(settings).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(logout).toBeFocused();
  await page.keyboard.press('Home');
  await expect(invitations).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(menu).toHaveCount(0);

  const original = page.viewportSize()!;
  await page.setViewportSize({ width: 690, height: 245 });
  await trigger.press('ArrowUp');
  await expect(logout).toBeFocused();
  await expect(logout).toBeInViewport({ ratio: 0.95 });
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await page.setViewportSize(original);
  await trigger.click();
  await header.getByText('Tuim', { exact: true }).click();
  await expect(menu).toHaveCount(0);

  await trigger.press('Space');
  await settings.press('Enter');
  await expect(page).toHaveURL(/\/configuracoes$/);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(explorer).toBeVisible();
  await trigger.click();
  await expect(settings).toHaveAttribute('aria-current', 'page');
  await settings.click();
  await expect(menu).toHaveCount(0);
  await explorer.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(explorer).toHaveCount(0);

  async function openSettings() {
    await trigger.click();
    await settings.click();
    await expect(page).toHaveURL(/\/configuracoes$/);
    await expect(home).toHaveAttribute('href', '/');
    await expect(home).toHaveCSS('text-decoration-line', 'none');
    await expect(home).toBeInViewport({ ratio: 0.99 });
    await expect(home.getByText('Firebird Studio', { exact: true })).toBeInViewport({ ratio: 0.99 });
    const bounds = await home.boundingBox();
    const navigation = await explorer.boundingBox();
    if (!bounds || !navigation) throw new Error('Marca ou navegação fora da tela.');
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(navigation.x);
  }

  for (const viewport of [original, { width: 1024, height: 700 }, { width: 390, height: 844 }, { width: 320, height: 640 }]) {
    await test.step(`a marca volta ao Explorador por clique e teclado em ${viewport.width}px`, async () => {
      await page.setViewportSize(viewport);
      await openSettings();
      await page.evaluate(() => { document.documentElement.dataset.theme = 'cm-green'; });
      await home.locator('.console-emblem').click();
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
      await expect(explorer).toHaveCount(0);

      await openSettings();
      await page.evaluate(() => { document.documentElement.dataset.theme = 'cm-dark'; });
      await explorer.focus();
      await page.keyboard.press('Shift+Tab');
      await expect(home).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(explorer).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(home).toBeFocused();
      await expect(home.and(page.locator(':focus-visible'))).toBeVisible();
      await expect(home).toHaveCSS('outline-width', '2px');
      await expect(home).not.toHaveCSS('outline-style', /^(hidden|none)$/);
      await expect(home).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
      const evidence = process.env.E2E_HEADER_EVIDENCE;
      if (evidence) {
        const bounds = await home.boundingBox();
        if (!bounds) throw new Error('Marca fora da área visível.');
        const { x, y, width, height } = bounds;
        await page.screenshot({ path: join(evidence, `marca-${viewport.width}.png`), animations: 'disabled',
          clip: { x: x - 6, y: y - 6, width: width + 12, height: height + 12 } });
      }
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(/\/$/);
      await expect(page.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
      await expect(explorer).toHaveCount(0);
    });
  }
  await page.setViewportSize(original);

  await trigger.click();
  const signOut = page.waitForRequest(req => req.method() === 'POST' && !!req.headers()['next-action']);
  await logout.press('Enter');
  await signOut;
  await expect(page).toHaveURL(/\/login$/);
  await page.goto('/');
  await expect(page).toHaveURL(/\/login$/);
});
