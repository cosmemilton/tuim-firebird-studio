import { expect, type Page } from '@playwright/test';

export type UserDestination = 'Convites de acesso' | 'Segurança da conta' | 'Configurações' | 'Histórico de e-mail';

export async function openUserMenu(page: Page) {
  const trigger = page.getByRole('button', { name: /^Menu do usuário/ });
  await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: 'Sair', exact: true })).toBeVisible();
  return trigger;
}

export async function chooseUserAction(page: Page, name: UserDestination | 'Sair') {
  await openUserMenu(page);
  await page.getByRole(name === 'Sair' ? 'button' : 'link', { name, exact: true }).click();
  if (name !== 'Sair') await expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible();
}

export async function expectCurrentUserLink(page: Page, name: UserDestination) {
  const trigger = await openUserMenu(page);
  await expect(page.getByRole('link', { name, exact: true })).toHaveAttribute('aria-current', 'page');
  await page.keyboard.press('Escape');
  await expect(trigger).toBeFocused();
}
