import { expect, test } from '@playwright/test';
import { join } from 'node:path';
import { login } from './support/local-login';
import { passwordConfirmation } from './support/password-confirmation';
import { chooseUserAction } from './support/user-menu';

const providers = [
  { name: 'Google', menu: 'Segurança da conta', tab: 'Configuração do Google', label: 'Permitir login com Google' },
  { name: 'SMTP', menu: 'Configurações', tab: 'Envio de e-mail', label: 'Permitir envio de e-mails do console' },
] as const;

for (const provider of providers) {
  test(`${provider.name} com teclado, campos desativados e rodapé alinhado`, async ({ page }) => {
    const password = process.env.E2E_ADMIN_PASSWORD;
    if (!password) throw new Error('Senha de teste ausente.');
    await login(page, 'Administrator', password);
    await chooseUserAction(page, provider.menu);
    await page.getByRole('tab', { name: provider.tab, exact: true }).click();
    const panel = page.getByRole('tabpanel', { name: provider.tab });
    const toggle = panel.getByRole('switch', { name: provider.label });
    const save = panel.getByRole('button', { name: /^Salvar configuração/ });
    await expect(toggle).not.toBeChecked();
    await toggle.focus();
    await page.keyboard.press('Tab');
    await expect(save).toBeFocused();
    await page.keyboard.press('Enter');
    await passwordConfirmation(page, 'administrator').cancel();
    await expect(toggle).not.toBeChecked();

    for (const width of [1366, 900, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const theme of ['cm-green', 'cm-dark']) {
        await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
        for (const enabled of [false, true]) {
          if (enabled !== await toggle.isChecked()) await toggle.press('Space');
          await expect(toggle).toBeChecked({ checked: enabled });
          await expect(save).toBeEnabled();
          const layout = await panel.evaluate(root => {
            const form = root.querySelector('form')!;
            const first = form.querySelector('[role="switch"]')!.getBoundingClientRect();
            const button = form.querySelector('button[type="submit"]')!.getBoundingClientRect();
            const inputs = Array.from(form.querySelectorAll('input:not([type="hidden"])'))
              .map(input => input.getBoundingClientRect()).filter(bounds => bounds.width);
            return {
              switchFirst: inputs.every(input => input.top >= first.bottom),
              saveLast: inputs.every(input => input.bottom <= button.top),
              rightGap: Math.abs(form.getBoundingClientRect().right - button.right),
              overflow: document.documentElement.scrollWidth - innerWidth,
            };
          });
          expect(layout.switchFirst && layout.saveLast).toBe(true);
          expect(layout.rightGap).toBeLessThanOrEqual(1);
          expect(layout.overflow).toBeLessThanOrEqual(0);
          const directory = process.env.E2E_SETTINGS_EVIDENCE;
          if (directory) {
            const file = [provider.name, width, theme, enabled ? 'on' : 'off'].join('-');
            await panel.screenshot({ path: join(directory, file + '.png'), animations: 'disabled' });
          }
        }
      }
    }
  });
}
