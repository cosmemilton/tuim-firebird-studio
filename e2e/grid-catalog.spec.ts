import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';
import { captureCatalog } from './support/capture-catalog';
import { submitWorkspaceLogin } from './support/local-login';

test('Dados usa somente a grade e preserva as ações da tabela e a leitura da view', async ({ page }) => {
  test.skip(process.env.E2E_VIEW !== '1' || process.env.E2E_FB_SECOND_DB !== 'console_lab',
    'Requer o laboratório descartável com tabela e view de duas linhas.');
  test.setTimeout(150_000);
  page.setDefaultTimeout(20_000);
  expect(process.env.E2E_FB_PROBE_USER).toBe('PROBE_USER');
  const wait = { timeout: 25_000 };
  const tree = page.getByTestId('connection-tree');
  const node = (name: string) => tree.getByRole('button', { name, exact: true });
  const workspace = page.getByTestId('object-workspace').filter({ visible: true });
  const button = (name: string) => workspace.getByRole('button', { name, exact: true });
  const dialog = (name: string) => page.getByRole('dialog', { name, exact: true });
  const editActions = workspace.getByRole('group', { name: 'Operações da tabela' });
  const filter = workspace.getByLabel('Filtrar na amostra', { exact: true });

  await page.goto('/login');
  await submitWorkspaceLogin(page);

  for (const name of ['TESTE_EDICAO', 'V_EDITAR']) {
    const table = name === 'TESTE_EDICAO';
    const label = table ? 'Tabela' : 'View';
    // A fresh read through the view also verifies that the canceled edits never reached Firebird.
    if (!table) await page.reload();
    await page.setViewportSize({ width: 1440, height: 900 });
    await node('Laboratório').click();
    const category = node(table ? 'Tabelas' : 'Views');
    if (!await category.isVisible()) await node('Expandir Laboratório').click();
    await category.click();
    await node(name).click();
    const tabs = workspace.getByRole('tablist', { name: 'Detalhes de ' + name, exact: true });
    await tabs.getByRole('tab', { name: 'Dados', exact: true }).click();
    const grid = workspace.getByRole('table', { name: 'Dados de ' + name, exact: true });
    const rows = grid.locator('tbody tr');
    await expect(rows).toHaveCount(2, wait);
    await expect(grid).toContainText('Primeiro');
    await expect(grid).toContainText('Segundo');
    await expect(workspace.getByRole('group', { name: 'Modo de visualização' })).toHaveCount(0);
    await expect(workspace.getByRole('button', { name: /^(Grade|Formulário|Imprimir|Imprimir registros)$/ })).toHaveCount(0);
    if (!table) {
      await expect(editActions).toHaveCount(0);
      await expect(workspace.getByRole('button', { name: /^(Inserir|Editar|Excluir) registro$/ })).toHaveCount(0);
    }

    await rows.first().press('ArrowDown');
    await expect(rows.last()).toBeFocused();
    await expect(rows.last()).toHaveAttribute('aria-current', 'true');
    await expect(button('Próximo registro')).toBeDisabled();
    await button('Registro anterior').click();
    await expect(rows.first()).toHaveAttribute('aria-current', 'true');
    await button('Último registro').click();
    await expect(rows.last()).toHaveAttribute('aria-current', 'true');
    await button('Primeiro registro').click();
    await expect(rows.first()).toHaveAttribute('aria-current', 'true');

    await filter.fill('sem correspondência');
    await expect(workspace.getByText('Nenhum registro corresponde ao filtro.')).toBeVisible();
    await filter.fill('  sEgUnDo  ');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('Segundo');
    await button('Exportar dados').press('Enter');
    const exp = dialog('Exportar dados');
    await exp.getByRole('combobox', { name: 'Formato', exact: true }).click();
    await page.getByRole('option', { name: 'CSV', exact: true }).click();
    await expect(exp.getByLabel('Prévia da exportação')).toContainText('Segundo');
    const [file] = await Promise.all([
      page.waitForEvent('download', wait),
      exp.getByRole('button', { name: 'Baixar arquivo', exact: true }).click(),
    ]);
    expect(file.suggestedFilename()).toBe(name + '.csv');
    const csv = await readFile(await file.path(), 'utf8');
    expect(csv).toContain('Segundo');
    expect(csv).not.toContain('Primeiro');
    await exp.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(exp).toHaveCount(0);

    if (table) {
      await expect(editActions).toBeVisible();
      for (const action of ['Editar registro', 'Inserir registro']) {
        await button(action).click();
        const modal = dialog(action);
        const value = modal.getByLabel('Valor de NOME');
        if (action === 'Editar registro') await expect(value).toHaveValue('Segundo');
        else await modal.getByLabel('Valor de ID').fill('777');
        await value.fill('Descartar este rascunho');
        await modal.getByRole('button', { name: 'Cancelar', exact: true }).click();
        await expect(modal).toHaveCount(0);
      }
    }
    await filter.clear();
    await expect(rows).toHaveCount(2);
    await expect(grid).not.toContainText('Descartar este rascunho');

    // Exercise the independent structure print command without opening an OS print dialog.
    const printed = await page.evaluateHandle(() => {
      const titles: string[] = [];
      window.print = () => { titles.push(document.querySelector('.fb-print-sheet h1')?.textContent ?? ''); };
      return titles;
    });
    await workspace.getByTestId('object-toolbar').getByRole('button', { name: 'Imprimir estrutura' }).click();
    await expect.poll(() => printed.jsonValue(), wait).toEqual([label + ' ' + name]);
    await printed.dispose();

    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'cm-green';
      document.documentElement.dataset.layout = 'a';
    });
    await captureCatalog(page, 'grade-' + name + '-claro', ['object-workspace', 'object-grid']);
    await page.evaluate(() => {
      document.documentElement.dataset.theme = 'cm-dark';
      document.documentElement.dataset.layout = 'b';
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await grid.scrollIntoViewIfNeeded();
    await expect(grid).toBeVisible();
    await expect(button('Exportar dados')).toBeVisible();
    const search = await filter.boundingBox();
    const download = await button('Exportar dados').boundingBox();
    expect(search && download && download.y < search.y + search.height && search.y < download.y + download.height).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await captureCatalog(page, 'grade-' + name + '-escuro-celular', ['object-workspace', 'object-grid']);
  }
});
