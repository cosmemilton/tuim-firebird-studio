import type { Page } from '@playwright/test';

// Some scenarios reach the form through a protected URL and assert that redirect.
export async function submitLocalLogin(page: Page, identifier: string, password: string) {
  await page.getByLabel('Usuário ou e-mail', { exact: true }).fill(identifier);
  await page.getByLabel('Senha', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

export async function login(page: Page, identifier: string, password: string) {
  await page.goto('/login');
  await submitLocalLogin(page, identifier, password);
}

export async function submitWorkspaceLogin(page: Page) {
  const password = process.env.E2E_WORKSPACE_PASSWORD;
  if (!password) throw new Error('O catálogo de teste requer E2E_WORKSPACE_PASSWORD.');
  await submitLocalLogin(page, 'leitura@example.test', password);
}
