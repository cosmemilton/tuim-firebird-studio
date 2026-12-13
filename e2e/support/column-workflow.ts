import { expect, type Page } from '@playwright/test';
import { captureCatalog } from './capture-catalog';

// Run only from the disposable schema fixture after opening Laboratório > ITENS.
export async function checkColumnWorkflow(page: Page) {
  const wait = { timeout: 30_000 };
  const editor = page.getByRole('region', { name:'Editor de colunas', exact:true });
  const grid = editor.getByRole('table', { name:'Colunas de ITENS', exact:true });
  const column = (name: string) => grid.getByRole('button', { name, exact:true });
  const columnNames = grid.locator('tbody tr td:nth-child(2) button > span:first-of-type');
  const action = (name: string) => editor.getByRole('button', { name, exact:true });
  const review = action('Revisar alterações');
  const apply = page.getByRole('button', { name:'Aplicar após confirmar', exact:true });
  const confirm = page.getByLabel('Digite ITENS para confirmar');
  const sql = page.getByLabel('SQL proposto', { exact:true });
  const initial = ['COD','NOME','PRECO','APELIDO'];
  const evidence = (name: string) => captureCatalog(page,name,['object-workspace']);
  await expect(grid).toBeVisible(wait);
  await expect(columnNames).toHaveText(initial);
  await expect(review).toBeDisabled();

  await column('PRECO').click();
  await expect(editor.getByLabel('Precisão total')).toHaveValue('12');
  await expect(editor.getByLabel('Escala')).toHaveValue('4');
  await expect(editor).toContainText('8 dígitos inteiros');
  await editor.scrollIntoViewIfNeeded();
  await evidence('colunas-definicao');

  const reorder = action('Reordenar');
  await reorder.press('Enter');
  await expect(column('PRECO')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(columnNames).toHaveText(['COD','PRECO','NOME','APELIDO']);
  await expect(column('PRECO')).toBeFocused();
  const rows = grid.locator('tbody tr');
  await rows.nth(3).dragTo(rows.nth(2), {
    sourcePosition:{ x:18,y:12 }, targetPosition:{ x:18,y:12 },
  });
  const reordered = ['COD','PRECO','APELIDO','NOME'];
  await expect(columnNames).toHaveText(reordered);
  await evidence('colunas-reordenacao');
  await reorder.click();
  await column('NOME').click();
  await editor.getByLabel('Comprimento').fill('32');
  await review.click();
  await expect(apply).toBeVisible(wait);
  await expect(apply).toBeDisabled();
  await expect(confirm).toBeEmpty();
  await expect(sql).toContainText('"PRECO" POSITION 2');
  await expect(sql).toContainText('"APELIDO" POSITION 3');
  await expect(sql).toContainText('"NOME" TYPE VARCHAR(32)');
  await evidence('colunas-revisao');
  await page.getByRole('button', {name:'Voltar',exact:true}).click();
  await expect(columnNames).toHaveText(reordered);
  await expect(editor.getByLabel('Comprimento')).toHaveValue('32');
  await action('Descartar rascunho').click();
  await expect(columnNames).toHaveText(initial);
  await expect(editor.getByLabel('Comprimento')).toHaveValue('20');
  await expect(review).toBeDisabled();

  await action('Excluir coluna').click();
  await column('APELIDO').click();
  await action('Editar domínio').click();
  await expect(page.getByText(/Revise ou descarte o rascunho das colunas/).first()).toBeVisible();
  await expect(editor).toBeVisible();
  await reorder.click();
  await expect(columnNames).toHaveText(['COD','PRECO','APELIDO']);
  await column('APELIDO').press('ArrowUp');
  await expect(columnNames).toHaveText(['COD','APELIDO','PRECO']);
  await reorder.click();
  await action('Descartar rascunho').click();
  await expect(columnNames).toHaveText(initial);

  await action('Nova coluna').click();
  await editor.getByLabel('Nome da nova coluna').fill('QUANTIDADE');
  await review.click();
  await expect(apply).toBeVisible(wait);
  await expect(apply).toBeDisabled();
  await expect(sql).toContainText('ADD "QUANTIDADE" INTEGER');
  await expect(sql).not.toContainText('POSITION');
  await confirm.fill('OUTRA');
  await expect(apply).toBeDisabled();
  await confirm.fill('ITENS');
  await expect(apply).toBeEnabled();
  await apply.click();
  await expect(apply).toBeHidden(wait);
  await expect(columnNames).toHaveText([...initial,'QUANTIDADE'], wait);
  await expect(review).toBeDisabled(wait);
  await expect(action('Descartar rascunho')).toHaveCount(0);
  await editor.scrollIntoViewIfNeeded();
  await evidence('colunas-aplicadas');
}
