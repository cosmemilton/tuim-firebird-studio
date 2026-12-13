import { expect, test, type Locator } from '@playwright/test';
import { captureCatalog } from './support/capture-catalog';
import { checkColumnWorkflow } from './support/column-workflow';
import { checkLargeImpact } from './support/impact-check';
import { submitWorkspaceLogin } from './support/local-login';

test.use({ actionTimeout: 20_000 });

test('insere, cancela uma edição, altera e exclui um registro pela aba Dados', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer o laboratório Firebird descartável.');
  test.setTimeout(150_000);
  expect(process.env.E2E_FB_SECOND_DB).toBe('console_lab');
  const table = 'TESTE_EDICAO';
  const id = '35';
  const initial = 'Café da manhã';
  const changed = "Café d'Ávila";
  const tree = page.getByTestId('connection-tree');
  const node = (name: string) => tree.getByRole('button', { name, exact: true });
  const operations = page.getByRole('group', { name: 'Operações da tabela' });
  const grid = page.getByRole('table', { name: 'Dados de ' + table, exact: true });
  const row = grid.getByRole('row').filter({ has: page.getByRole('cell', { name: id, exact: true }) });
  const empty = page.getByText('A consulta não retornou linhas.', { exact: true });
  const wait = { timeout: 25_000 };

  async function openData() {
    await node('Laboratório').click();
    await node('Expandir Laboratório').click();
    await node('Tabelas').click();
    await node(table).click();
    const tabs = page.getByRole('tablist', { name: 'Detalhes de ' + table, exact: true });
    await tabs.getByRole('tab', { name: 'Dados', exact: true }).click();
    await expect(operations).toBeVisible(wait);
  }

  async function openDialog(name: string) {
    await operations.getByRole('button', { name, exact: true }).click();
    const dialog = page.getByRole('dialog', { name, exact: true });
    await expect(dialog.getByText('Laboratório', { exact: true })).toBeVisible();
    await expect(dialog.getByText(table, { exact: true })).toBeVisible();
    return dialog;
  }

  async function confirm(dialog: Locator) {
    const name = dialog.getByLabel('Digite o nome exato da tabela');
    const submit = dialog.getByRole('button', { name: 'Confirmar', exact: true });
    await name.fill(table.toLowerCase());
    await expect(submit).toBeDisabled();
    await name.fill(table);
    await submit.click();
    await expect(dialog).toHaveCount(0, wait);
  }

  await page.goto('/');
  await submitWorkspaceLogin(page);
  await openData();
  await expect(empty).toBeVisible(wait);
  await expect(operations.getByRole('button', { name: 'Editar registro' })).toBeDisabled();

  const insert = await openDialog('Inserir registro');
  await insert.getByLabel('Valor de ID').fill(id);
  await insert.getByLabel('Valor de NOME').fill(initial);
  await insert.getByRole('button', { name: 'Revisar alterações' }).click();
  await expect(insert).toContainText(initial);
  await captureCatalog(page,'confirmar-registro',['object-workspace']);
  await confirm(insert);
  await expect(row.getByRole('cell')).toHaveText([id, initial], wait);

  await row.click();
  const cancel = await openDialog('Editar registro');
  await expect(cancel.getByLabel('Valor de ID')).toHaveCount(0);
  await expect(cancel.getByLabel('Valor de NOME')).toHaveValue(initial);
  await cancel.getByLabel('Valor de NOME').fill('Descartar esta alteração');
  await cancel.getByRole('button', { name: 'Revisar alterações' }).click();
  await expect(cancel).toContainText('Descartar esta alteração');
  await cancel.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await expect(cancel).toHaveCount(0);
  await expect(row.getByRole('cell')).toHaveText([id, initial], wait);
  // Reabrir a tabela evita que o estado em memória da grade oculte uma gravação indevida.
  await page.reload();
  await openData();
  await expect(row.getByRole('cell')).toHaveText([id, initial], wait);

  await row.click();
  const update = await openDialog('Editar registro');
  await update.getByLabel('Valor de NOME').fill(changed);
  await update.getByRole('button', { name: 'Revisar alterações' }).click();
  await expect(update).toContainText(initial);
  await expect(update).toContainText(changed);
  await confirm(update);
  await expect(row.getByRole('cell')).toHaveText([id, changed], wait);

  await row.click();
  const remove = await openDialog('Excluir registro');
  await expect(remove).toContainText(changed);
  await confirm(remove);
  await expect(empty).toBeVisible(wait);
  await expect(operations.getByRole('button', { name: 'Excluir registro' })).toBeDisabled();
  await expect(row).toHaveCount(0);
});

test('revisa, cancela e confirma DDL com F2 somente na tabela da fixture', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer o laboratório Firebird descartável.');
  test.setTimeout(100_000);
  expect(process.env.E2E_FB_SECOND_DB).toBe('console_lab');
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await submitWorkspaceLogin(page);
  const node = (name: string) => page.getByTestId('connection-tree').getByRole('button', { name, exact:true });
  await node('Laboratório').click();
  await node('Expandir Laboratório').click();
  await node('Tabelas').click();
  await node('TESTE_EDICAO').click();
  const columns = page.getByRole('table', { name:'Colunas de TESTE_EDICAO' });
  const tab = page.getByRole('tab', { name:'Colunas', exact:true });
  const dialog = page.getByRole('dialog');
  await expect(columns).toBeVisible();
  await tab.press('F2');
  await dialog.getByRole('combobox', { name: 'Operação' }).click();
  await page.getByRole('option', { name: 'Preparar log da tabela' }).click();
  await dialog.getByRole('button', { name: 'Gerar script' }).click();
  const preview = dialog.getByLabel('Prévia do script SQL');
  await expect(preview).toContainText('CREATE TRIGGER');
  await expect(preview).toContainText('"TESTE_EDICAO"');
  await captureCatalog(page,'gerar-log',['object-workspace']);
  await dialog.getByRole('button', { name: 'Voltar' }).click();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  for (const cancel of [true, false]) {
    await tab.press('F2');
    await dialog.getByLabel('Nome da nova coluna').fill('QUANTIDADE');
    await dialog.getByRole('button', { name:'Revisar alteração' }).click();
    const confirm = dialog.getByRole('button', { name:'Confirmar alteração', exact:true });
    await expect(confirm).toBeDisabled();
    if (cancel) {
      await dialog.getByRole('button', { name:'Cancelar' }).click();
      await expect(columns).not.toContainText('QUANTIDADE');
      continue;
    }
    await dialog.getByLabel('Digite TESTE_EDICAO para confirmar').fill('TESTE_EDICAO');
    await captureCatalog(page,'confirmar-estrutura',['object-workspace']);
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(columns).toContainText('QUANTIDADE');
    await captureCatalog(page,'coluna-adicionada',['object-workspace']);
  }
});

test('editor de colunas revisa posição, geração e dependências com milhares de vínculos', async ({page})=>{
  test.skip(process.env.E2E_COLUMNS!=='1'||process.env.E2E_FB_SECOND_DB!=='console_lab','Requer a fixture de estrutura isolada.');
  test.setTimeout(220_000);
  await page.setViewportSize({width:1440,height:920});
  await page.goto('/');
  await submitWorkspaceLogin(page);
  const button=(name:string)=>page.getByRole('button',{name,exact:true});
  const tree=page.getByTestId('connection-tree');
  const node=(name:string)=>tree.getByRole('button',{name,exact:true});
  await node('Laboratório').click();
  await node('Expandir Laboratório').click();
  await node('Tabelas').click();
  await node('ITENS').click();
  const editor=page.getByRole('region',{name:'Editor de colunas'});
  const field=(name:string)=>editor.getByRole('button',{name,exact:true});
  const sub=(name:string)=>editor.getByRole('tab',{name,exact:true});
  const choose=async(label:string,choice:string)=>{
    await page.getByRole('combobox',{name:label,exact:true}).click();
    await page.getByRole('option',{name:choice,exact:true}).click();
  };
  await expect(editor).toBeVisible({timeout:30000});
  await field('APELIDO').click();
  await field('Editar domínio').click();
  const shared=page.getByRole('region',{name:'Editar domínio',exact:true});
  await expect(shared).toBeVisible({timeout:30000});
  for(const [width,height,dark] of [[1440,920,false],[390,844,false],[390,844,true],[1440,920,true]] as const){
    await page.setViewportSize({width,height});
    await page.evaluate(night=>{
      document.documentElement.dataset.theme=night?'cm-dark':'cm-green';
      document.documentElement.dataset.layout=night?'b':'a';
    },dark);
    await checkLargeImpact(page);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  }
  await choose('Valor padrão','Definir valor');
  await shared.getByLabel('Novo valor padrão').fill('teste');
  await shared.getByLabel('Filtrar por tipo ou objeto').fill('ITEM_24.CAMPO_100');
  await button('Revisar alterações').click();
  const review=page.getByRole('region',{name:'Revisar alterações'});
  await expect(review.getByLabel('SQL proposto')).toContainText('ALTER DOMAIN "DM_TEXTO" SET DEFAULT',{timeout:30000});
  await expect(review.getByTestId('schema-impact').getByRole('status')).toContainText('2.401');
  await button('Voltar').click();
  await button('Descartar e voltar às colunas').click();
  await field('COD').click();
  await sub('Autoincremento').click();
  await choose('Geração de valores','Sequência + trigger');
  await captureCatalog(page,'geracao-sequencia',['object-workspace']);
  await field('Revisar alterações').click();
  await expect(review.getByLabel('SQL proposto')).toContainText('NEW."COD" IS NULL',{timeout:30000});
  await expect(review).toContainText('Próximo número previsto 11');
  await button('Voltar').click();
  await field('Descartar rascunho').click();
  await sub('Definição').click();
  await checkColumnWorkflow(page);
  await field('APELIDO').click();
  await field('Editar domínio').click();
  await expect(shared).toBeVisible({timeout:30000});
  await choose('Valor padrão','Definir valor');
  await shared.getByLabel('Novo valor padrão').fill('revisado');
  await button('Revisar alterações').click();
  await expect(review.getByLabel('SQL proposto')).toContainText("SET DEFAULT 'revisado'",{timeout:30000});
  await expect(review.getByTestId('schema-impact').getByRole('status')).toContainText('2.401');
  await review.getByLabel('Digite DM_TEXTO para confirmar').fill('DM_TEXTO');
  await button('Aplicar após confirmar').click();
  await expect(editor).toBeVisible({timeout:30000});
  await field('APELIDO').click();
  await field('Editar domínio').click();
  await expect(shared).toContainText("Padrão do domínio · 'revisado'",{timeout:30000});
});
