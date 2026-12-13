import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';

export function passwordConfirmation(page: Page, scope: 'administrator' | 'account') {
  const name = scope === 'administrator' ? 'Senha atual do Administrator' : 'Senha atual';
  const dialog = page.getByRole('dialog').filter({ has: page.getByLabel(name, { exact: true }) });
  const field = dialog.getByLabel(name, { exact: true });
  const confirm = dialog.getByRole('button', { name: 'Confirmar', exact: true });

  async function expectEmpty() {
    await expect(field).toHaveAttribute('type', 'password');
    await expect(field).toBeFocused();
    // Assert only emptiness to keep the password out of assertion diagnostics.
    await expect.poll(async () => (await field.inputValue()).length === 0).toBe(true);
  }

  return {
    async cancel() {
      await expectEmpty();
      await field.fill(randomUUID());
      await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
      await expect(dialog).toBeHidden();
    },
    async rejectInvalid() {
      await expectEmpty();
      await field.fill(randomUUID());
      await field.press('Enter');
      await expect(page.getByText('A senha atual está incorreta.', { exact: true }).last()).toBeVisible();
      await expectEmpty();
    },
    async confirm(password: string) {
      await expectEmpty();
      await field.fill(password);
      await confirm.click();
      await expect(dialog).toBeHidden();
    },
  };
}
