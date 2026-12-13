import { expect, type Page } from '@playwright/test';
import { captureCatalog } from './capture-catalog';

// Called with the domain editor already open on the disposable database.
// No draft edits or writes. The filter is cleared at the end.
export async function checkLargeImpact(page: Page) {
  const editor = page.getByRole('region', { name:'Editar domínio', exact:true });
  const panel = editor.getByTestId('schema-impact');
  const list = panel.getByTestId('schema-impact-list');
  const rows = list.locator('tbody tr');
  const filter = panel.getByLabel('Filtrar por tipo ou objeto', {exact:true});
  const counter = panel.getByRole('status');
  const go = (name: string) => panel.getByRole('button', {name, exact:true});
  const regions = ['schema-impact','schema-impact-list'];
  const theme = await page.locator('html').getAttribute('data-theme');
  const suffix = (theme === 'cm-dark' ? 'escuro' : 'claro') + '-' + page.viewportSize()?.width;
  const dimensions = () => list.evaluate(node => {
    const rect = node.getBoundingClientRect();
    return {
      header:node.querySelector('th')!.getBoundingClientRect().top - rect.top,
      row:node.querySelector('tbody tr')!.getBoundingClientRect().height,
      height:node.clientHeight, content:node.scrollHeight, top:node.scrollTop,
      width:node.clientWidth, contentWidth:node.scrollWidth, windowOffset:window.scrollY,
    };
  });
  await expect(rows).toHaveCount(50,{timeout:30000});
  await expect(list.getByRole('columnheader')).toHaveText(['Tipo','Objeto']);
  const total = Number((await counter.innerText()).replace(/\D/g,''));
  expect(total).toBeGreaterThanOrEqual(2400);
  await panel.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
  await list.focus();
  const initial = await dimensions();
  expect(initial.height).toBeLessThan(initial.content);
  expect(initial.contentWidth).toBeLessThanOrEqual(initial.width+1);
  expect(initial.row).toBeLessThanOrEqual(32);
  expect(initial.top).toBe(0);
  await list.press('End');
  await expect.poll(async () => {
    const d = await dimensions();
    return Math.abs(d.top + d.height - d.content);
  }).toBeLessThanOrEqual(1);
  const bottom = await dimensions();
  expect(Math.abs(bottom.header - initial.header)).toBeLessThanOrEqual(1);
  expect(bottom.windowOffset).toBe(initial.windowOffset);
  console.log('Impacto do domínio', suffix, {total, initial, bottom});
  await captureCatalog(page, 'impacto-rolagem-' + suffix, regions);

  await go('Próxima página').press('Enter');
  await expect(list).toBeFocused();
  await expect(panel.getByText(/^Página 2 de /)).toBeVisible();
  expect((await dimensions()).top).toBe(0);
  await go('Última página').click();
  await expect(go('Última página')).toBeDisabled();
  await expect(rows).toHaveCount(total % 50 || 50);
  await go('Primeira página').click();
  await expect(go('Primeira página')).toBeDisabled();
  await filter.fill(' item_01.campo_ ');
  await expect(counter).toHaveText(/^100 de /);
  await expect(rows).toHaveCount(50);
  await expect(rows.first().getByRole('cell')).toHaveText(['Coluna da tabela', 'ITEM_01.CAMPO_001']);
  await go('Próxima página').click();
  await expect(rows.last().getByRole('cell')).toHaveText(['Coluna da tabela','ITEM_01.CAMPO_100']);
  await filter.fill('ITEM_24.CAMPO_100');
  await expect(rows).toHaveCount(1);
  await expect(rows.first().getByRole('cell')).toHaveText(['Coluna da tabela','ITEM_24.CAMPO_100']);
  await expect(counter).toHaveText(/^1 de /);
  await expect(go('Próxima página')).toHaveCount(0);
  await captureCatalog(page, 'impacto-filtro-' + suffix, regions);

  await filter.fill('CAMPO_INEXISTENTE');
  await expect(list).toContainText('Nenhum objeto corresponde ao filtro.');
  await expect(counter).toHaveText(/^0 de /);
  await filter.clear();
  await expect(rows).toHaveCount(50);
  await expect(go('Primeira página')).toBeDisabled();
  await panel.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
  await captureCatalog(page, 'impacto-dominios-' + suffix, regions);
}
