import { expect, test, type Page } from '@playwright/test';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { captureCatalog as evidence } from './support/capture-catalog';
import { login, submitWorkspaceLogin } from './support/local-login';

test.use({ actionTimeout: 15_000 });

async function enterCatalogMember(page: Page) {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  await submitWorkspaceLogin(page);
}

// These scenarios change only the presentation without discarding the SQL/catalog workspace.
// Preference controls and persistence are covered through Configurações in explorer.spec.ts.
async function switchCatalogAppearance(page: Page, layout?: 'b') {
  await page.evaluate((nextLayout) => {
    document.documentElement.dataset.theme = 'cm-dark';
    if (nextLayout) document.documentElement.dataset.layout = nextLayout;
  }, layout);
}

test('busca objetos e colunas por conexão sem pesquisar os valores dos registros', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer Comercial e Laboratório descartáveis.');
  test.setTimeout(150_000);
  const wait = { timeout: 25_000 };
  const title = 'Buscar em metadados';
  const tree = page.getByTestId('connection-tree');
  const filter = tree.getByLabel('Filtrar conexões e objetos');
  const node = (name: string) => tree.getByRole('button', { name, exact: true });
  const actions = page.getByRole('region', { name: 'Ações do banco', exact: true });
  const open = actions.getByRole('button', { name: title, exact: true });
  const strip = page.getByRole('tablist', { name: 'Objetos abertos' });
  const tab = (name: string) => strip.getByRole('tab', { name, exact: true });
  const form = page.getByRole('search', { name: 'Pesquisar metadados' });
  const field = form.getByLabel('Nome do objeto ou da coluna', { exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const results = page.getByRole('table', { name: 'Objetos e colunas encontrados' });
  const hit = (name: string, column?: string) => results.getByRole('button', {
    name: 'Abrir ' + name + (column ? ' · ' + column : ''), exact: true,
  });
  const empty = page.getByText('Nenhum objeto ou coluna encontrado.', { exact: true });
  const regions = ['connection-tree', 'connection-toolbar', 'catalog-workarea'];

  async function search(value: string, keyboard = false) {
    await field.fill(value);
    if (keyboard) await field.press('Enter');
    else await button('Buscar').click();
  }
  async function checkObject(name: string) {
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true', wait);
    await expect(page.getByRole('tablist', { name: 'Detalhes de ' + name, exact: true })).toBeVisible(wait);
    await tab(title).click();
    await expect(tab(title)).toHaveAttribute('aria-selected', 'true');
  }

  await enterCatalogMember(page);
  await node('Comercial').click();
  await page.keyboard.press('Control+k');
  await expect(filter).toBeFocused();
  await filter.fill('Comercial');
  await open.press('Enter');
  await expect(tab(title)).toHaveAttribute('aria-selected', 'true', wait);
  await expect(field).toBeFocused(wait);
  await field.fill('   ');
  await expect(button('Buscar')).toBeDisabled();
  await search('  cLiEnTeS  ', true);
  await expect(hit('CLIENTES')).toBeVisible(wait);
  await results.getByRole('row').filter({ has:page.getByRole('button', {name:'Abrir CLIENTES', exact:true}) }).getByRole('cell').first().click();
  await checkObject('CLIENTES');
  await expect(field).toHaveValue('  cLiEnTeS  ');
  await expect(hit('CLIENTES')).toBeVisible(wait);
  await expect(filter).toHaveValue('Comercial');
  await filter.clear();

  await search('Comércio São José');
  await expect(empty).toBeVisible(wait);
  await expect(results).toHaveCount(0);
  await search('  iD  ', true);
  for (const table of ['CLIENTES', 'PEDIDOS', 'PRODUTOS']) await expect(hit(table, 'ID')).toBeVisible(wait);
  await expect(hit('TESTE_EDICAO', 'ID')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-green');
  await evidence(page, 'busca-colunas-claro', regions);
  await hit('PEDIDOS', 'ID').press('Enter');
  await checkObject('PEDIDOS');
  await expect(field).toHaveValue('  iD  ');
  await expect(hit('PEDIDOS', 'ID')).toBeVisible(wait);
  await search('TESTE_EDICAO');
  await expect(empty).toBeVisible(wait);
  await expect(hit('TESTE_EDICAO')).toHaveCount(0);
  await evidence(page, 'busca-sem-resultados', regions);

  await node('Laboratório').click();
  await expect(tab(title)).toHaveCount(0);
  await node('Expandir Laboratório').click();
  await expect(page.getByTestId('connection-toolbar')).toContainText('Catálogo carregado', wait);
  await open.click();
  await expect(field).toHaveValue('');
  await search('ID');
  await expect(hit('CLIENTES', 'ID')).toBeVisible(wait);
  await expect(hit('TESTE_EDICAO', 'ID')).toBeVisible(wait);
  await switchCatalogAppearance(page, 'b');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'b');
  await evidence(page, 'busca-laboratorio-escuro', regions);
  await node('Comercial').click();
  await expect(field).toHaveValue('TESTE_EDICAO');
  await expect(empty).toBeVisible(wait);
  await expect(hit('TESTE_EDICAO', 'ID')).toHaveCount(0);
  await node('Laboratório').click();
  await expect(field).toHaveValue('ID');
  await expect(hit('TESTE_EDICAO', 'ID')).toBeVisible(wait);

  await page.setViewportSize({ width: 390, height: 844 });
  await search('teste_edicao', true);
  await expect(hit('TESTE_EDICAO')).toBeVisible(wait);
  await field.scrollIntoViewIfNeeded();
  await expect(tab(title)).toHaveAttribute('aria-selected', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await evidence(page, 'busca-mobile', ['catalog-workarea']);
  await hit('TESTE_EDICAO').click();
  await checkObject('TESTE_EDICAO');
  await expect(hit('TESTE_EDICAO')).toBeVisible(wait);
  await tab(title).press('Delete');
  await expect(tab(title)).toHaveCount(0);
  await page.keyboard.press('Alt+Shift+f');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('');
  await expect(results).toHaveCount(0);
});

test('navega pelas dependências sem duplicar abas e mantém os objetos isolados por banco', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer Comercial e Laboratório descartáveis.');
  test.setTimeout(150_000);
  const wait = { timeout: 25_000 };
  const tree = page.getByTestId('connection-tree');
  const bank = (name: string) => tree.getByRole('button', { name, exact: true });
  const strip = page.getByRole('tablist', { name: 'Objetos abertos', exact: true });
  const tab = (name: string) => strip.getByRole('tab', { name, exact: true });
  const details = (name: string) => page.getByRole('tablist', { name: 'Detalhes de ' + name, exact: true });
  const section = (name: string, label: string) => details(name).getByRole('tab', { name: label, exact: true });
  const grid = (name: string) => page.getByRole('table', { name: 'Dependências de ' + name, exact: true });
  const link = (from: string, to: string, direction: 'Usado por' | 'Depende de') =>
    grid(from).getByRole('button', { name: 'Abrir ' + to + ' · ' + direction, exact: true }).first();
  const regions = ['connection-tree', 'connection-toolbar', 'object-workspace', 'object-grid'];

  async function openCustomers(database: string) {
    await bank(database).click();
    await expect(tab('CLIENTES')).toHaveCount(0);
    await bank('Expandir ' + database).click();
    const branch = tree.getByTestId('tree-connection').filter({ has: page.getByRole('button', { name: database, exact: true }) });
    await branch.getByRole('button', { name: 'Tabelas', exact: true }).click();
    await branch.getByRole('button', { name: 'CLIENTES', exact: true }).click();
    await section('CLIENTES', 'Dependências').click();
    await expect(grid('CLIENTES')).toBeVisible(wait);
  }

  async function roundTrip(target: string, keyboard: boolean) {
    const forward = link('CLIENTES', target, 'Usado por');
    await expect(forward).toBeEnabled(wait);
    if (keyboard) await forward.press('Enter');
    else await forward.click();
    await expect(tab(target)).toHaveAttribute('aria-selected', 'true', wait);
    await expect(tab('CLIENTES')).toHaveCount(1);
    await section(target, 'Dependências').click();
    const back = link(target, 'CLIENTES', 'Depende de');
    await expect(back).toBeEnabled(wait);
    if (target === 'P_CONSULTA') await evidence(page, 'dependencias-procedure', regions);
    if (keyboard) await back.click();
    else await back.press('Enter');
    await expect(tab('CLIENTES')).toHaveAttribute('aria-selected', 'true', wait);
    await expect(section('CLIENTES', 'Dependências')).toHaveAttribute('aria-selected', 'true');
    await expect(grid('CLIENTES')).toBeVisible(wait);
    await expect(tab('CLIENTES')).toHaveCount(1);
    await expect(tab(target)).toHaveCount(1);
  }

  await enterCatalogMember(page);
  await openCustomers('Comercial');
  const customers = grid('CLIENTES');
  await expect(customers.getByRole('columnheader', { name: 'Vínculo' })).toBeVisible();
  const restricted = customers.getByRole('row').filter({ has: page.getByText('V_INTERNA', { exact: true }) });
  await expect(restricted.first()).toContainText('Usado por');
  await expect(restricted.getByRole('link')).toHaveCount(0);
  await expect(customers.getByRole('button', { name: /^Abrir V_INTERNA\b/ })).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-green');
  await evidence(page, 'dependencias-comercial-claro', regions);
  await roundTrip('V_CLIENTES', false);
  await roundTrip('P_CONSULTA', true);
  await roundTrip('PEDIDOS', false);
  await roundTrip('V_CLIENTES', true);
  await section('CLIENTES', 'Dados').click();
  const data = page.getByRole('table', { name: 'Dados de CLIENTES', exact: true });
  await expect(data).toContainText('Comércio São José', wait);

  await openCustomers('Laboratório');
  await expect(tab('V_CLIENTES')).toHaveCount(0);
  await expect(tab('P_CONSULTA')).toHaveCount(0);
  await expect(tab('PEDIDOS')).toHaveCount(0);
  await expect(restricted).toHaveCount(0);
  await switchCatalogAppearance(page, 'b');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
  await expect(page.locator('html')).toHaveAttribute('data-layout', 'b');
  await evidence(page, 'dependencias-laboratorio-escuro', regions);
  await roundTrip('V_CLIENTES', true);
  await section('CLIENTES', 'Dados').click();
  await expect(data).toContainText('Pesquisa Açucena', wait);
  await expect(data).not.toContainText('Comércio São José');
  await bank('Comercial').click();
  await expect(data).toContainText('Comércio São José', wait);
  await expect(data).not.toContainText('Pesquisa Açucena');
  await expect(tab('P_CONSULTA')).toHaveCount(1);
  await expect(tab('PEDIDOS')).toHaveCount(1);
  await section('CLIENTES', 'Dependências').click();
  await expect(restricted.first()).toBeVisible();
});

function structureComparison(page: Page) {
  const wait = { timeout: 25_000 };
  const panel = page.getByRole('tabpanel', { name: 'Comparar estrutura', exact: true });
  const field = (name: string) => panel.getByRole('combobox', { name, exact: true });
  const first = field('Primeiro banco');
  const second = field('Segundo banco');
  const table = field('Tabela em comum');
  const compare = panel.getByRole('button', { name: 'Comparar', exact: true });
  const swap = panel.getByRole('button', { name: 'Inverter bancos', exact: true });
  const download = panel.getByRole('button', { name: 'Baixar comparação', exact: true });
  const option = (name: string) => page.getByRole('option', { name, exact: true });
  const objects = panel.getByRole('region', { name: 'Objetos comparados', exact: true });
  const columns = panel.getByRole('region', { name: 'Colunas comparadas', exact: true });
  // Capture only action IDs, never the request bodies containing connection details.
  const calls: string[] = [];
  page.on('request', request => {
    const id = request.headers()['next-action'];
    if (id) calls.push(id);
  });
  let compareAction: string;
  let resultAccess: string;
  let exportAccess: string | undefined;

  async function run(left: string, right: string) {
    await expect(download).toHaveCount(0);
    await expect(first).toHaveText('');
    await expect(second).toHaveText('');
    await expect(swap).toBeDisabled();
    await expect(compare).toBeDisabled();
    await first.press('Enter');
    await option(left).click();
    await expect(compare).toBeDisabled();
    await second.click();
    await expect(option(right)).toBeVisible();
    await expect(option(left)).toHaveCount(0);
    await second.press('Home');
    await second.press('Enter');
    await expect(first).toHaveText(left);
    await expect(second).toHaveText(right);
    await expect(download).toHaveCount(0);
    const start = calls.length;
    await compare.press('Enter');
    await expect(objects.getByRole('cell', { name: 'LAB_COMPARACAO', exact: true })).toBeVisible(wait);
    await expect(download).toBeEnabled();
    const loaded = calls.slice(start);
    // One comparison, then the same local access check for each of the two banks.
    resultAccess = loaded[loaded.length - 1];
    expect(loaded.filter(id => id === resultAccess).length).toBeGreaterThanOrEqual(2);
    const reads = loaded.filter(id => id !== resultAccess);
    expect(reads).toHaveLength(1);
    compareAction = reads[0];
  }

  function expectAuthorizationOnly(start: number) {
    const issued = calls.slice(start);
    expect(issued.includes(compareAction)).toBe(false);
    const checks = issued.filter(id => id !== resultAccess);
    expect(checks).toHaveLength(1);
    exportAccess ??= checks[0];
    expect(checks[0]).toBe(exportAccess);
  }

  async function report(left: string, right: string) {
    await expect(download).toBeEnabled();
    const start = calls.length;
    const [file] = await Promise.all([page.waitForEvent('download', wait), download.press('Enter')]);
    expectAuthorizationOnly(start);
    expect(file.suggestedFilename()).toBe('comparacao-estrutura.txt');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(await file.path()));
    // Fail without echoing report contents or environment values into a test log.
    const privateValues = ['Comércio São José', 'Pesquisa Açucena', 'leitura@example.test', '127.0.0.1',
      process.env.E2E_FB_PROBE_PASSWORD, process.env.E2E_FB_PROBE_USER, process.env.E2E_FB_PROBE_DB,
      process.env.E2E_FB_SECOND_DB, process.env.E2E_FB_PROBE_LIBRARY, process.env.E2E_WORKSPACE_PASSWORD];
    expect(privateValues.some(value => value && text.includes(value))).toBe(false);
    expect(/\b(SELECT|INSERT|CREATE|GRANT|UPDATE|DELETE|PASSWORD|SYSDBA)\b|\.fdb\b|\.dll\b|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i.test(text)).toBe(false);
    const lines = text.split(/\r?\n/);
    expect(lines[0]).toBe('Comparação de estrutura');
    expect(lines).toContain('Primeiro banco: ' + left);
    expect(lines).toContain('Segundo banco: ' + right);
    return lines;
  }

  async function expectPeerRemoved() {
    await expect(first).toHaveText('Laboratório', wait);
    await expect(second).toHaveText('', wait);
    await expect(compare).toBeDisabled();
    await expect(swap).toBeDisabled();
    await expect(table).toHaveCount(0);
    await expect(objects).toHaveCount(0);
    await expect(columns).toHaveCount(0);
    await expect(download).toHaveCount(0);
  }

  async function rejectRevokedDownload() {
    const start = calls.length;
    await download.press('Enter');
    await expectPeerRemoved();
    expectAuthorizationOnly(start);
  }

  return { first, second, table, swap, option, objects, columns, run, report, rejectRevokedDownload, expectPeerRemoved };
}

test('compara objetos e colunas de dois bancos, inverte os lados e descarta resultados ao desconectar', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer Comercial e Laboratório descartáveis.');
  test.setTimeout(150_000);
  const wait = { timeout: 25_000 };
  const tree = page.getByTestId('connection-tree');
  const bank = (name: string) => tree.getByRole('button', { name, exact: true });
  const strip = page.getByRole('tablist', { name: 'Objetos abertos' });
  const tab = strip.getByRole('tab', { name: 'Comparar estrutura', exact: true });
  const view = structureComparison(page);
  const cells = (grid: 'objects' | 'columns', name: string) => view[grid].getByRole('row')
    .filter({ has: page.getByRole('cell', { name, exact: true }) }).getByRole('cell');
  const regions = ['connection-tree', 'connection-toolbar', 'catalog-workarea'];

  await enterCatalogMember(page);
  for (const name of ['Comercial', 'Laboratório']) {
    await bank(name).click();
    await bank('Expandir ' + name).click();
    await expect(page.getByTestId('connection-toolbar')).toContainText('Catálogo carregado', wait);
  }
  await bank('Laboratório').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Comparar estrutura', exact: true }).press('Enter');
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await view.run('Comercial', 'Laboratório');
  await expect(cells('objects', 'LAB_COMPARACAO')).toHaveText(['Tabela', 'LAB_COMPARACAO', 'Em ambos']);
  await expect(cells('objects', 'TESTE_EDICAO')).toHaveText(['Tabela', 'TESTE_EDICAO', 'Só no segundo']);
  await expect(cells('objects', 'V_INTERNA')).toHaveText(['View', 'V_INTERNA', 'Só no primeiro']);
  await evidence(page, 'comparacao-objetos', regions);
  const inventory = await view.report('Comercial', 'Laboratório');
  expect(inventory).toEqual(expect.arrayContaining([
    'Tabela | LAB_COMPARACAO | Em ambos', 'Tabela | TESTE_EDICAO | Só no segundo', 'View | V_INTERNA | Só no primeiro',
    'Diferenças de colunas', 'Nenhuma tabela em comum selecionada.',
  ]));
  expect(inventory.join('\n')).not.toContain('SO_LABORATORIO');
  const filter = page.getByLabel('Filtrar por nome ou tipo', { exact: true });
  await filter.fill('  teste_edicao  ');
  await expect(cells('objects', 'TESTE_EDICAO')).toHaveCount(3);
  await expect(cells('objects', 'LAB_COMPARACAO')).toHaveCount(0);
  const privateTerm = 'termo-privado-sem-resultado';
  await filter.fill(privateTerm);
  const empty = await view.report('Comercial', 'Laboratório');
  expect(empty.join('\n').toLowerCase().includes(privateTerm)).toBe(false);
  expect(empty).toContain('Inventário de objetos (0)');
  expect(empty).toContain('Nenhum objeto listado para os filtros atuais.');
  await filter.fill('');
  await view.table.click();
  await expect(view.option('LAB_COMPARACAO')).toBeVisible();
  await expect(view.option('TESTE_EDICAO')).toHaveCount(0);
  await view.option('LAB_COMPARACAO').click();
  await expect(cells('columns', 'CHAVE')).toHaveText(['CHAVE', 'INTEGER', 'INTEGER', 'Em ambos'], wait);
  await expect(cells('columns', 'DESCRICAO')).toHaveText(['DESCRICAO', 'VARCHAR(20)', 'VARCHAR(35)', 'Em ambos']);
  await expect(cells('columns', 'MARCA')).toHaveText(['MARCA', 'INTEGER', 'TIMESTAMP', 'Em ambos']);
  await expect(cells('columns', 'SO_COMERCIAL')).toHaveText(['SO_COMERCIAL', 'INTEGER', '—', 'Só no primeiro']);
  await expect(cells('columns', 'SO_LABORATORIO')).toHaveText(['SO_LABORATORIO', '—', 'INTEGER', 'Só no segundo']);
  await evidence(page, 'comparacao-colunas', regions);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await view.objects.focus();
  await view.objects.press('End');
  await expect.poll(() => view.objects.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await view.objects.press('Home');
  const differences = page.getByRole('button', { name: 'Só diferenças', exact: true });
  await differences.press('Enter');
  await expect(differences).toHaveAttribute('aria-pressed', 'true');
  await expect(cells('objects', 'LAB_COMPARACAO')).toHaveCount(0);
  await expect(cells('objects', 'V_INTERNA')).toHaveCount(3);
  await expect(cells('columns', 'CHAVE')).toHaveCount(0);
  await expect(cells('columns', 'MARCA')).toHaveCount(4);
  await expect(cells('columns', 'SO_COMERCIAL')).toHaveCount(4);
  await evidence(page, 'comparacao-diferencas', regions);
  await filter.fill('  vIeW  ');
  const filtered = await view.report('Comercial', 'Laboratório');
  expect(filtered).toEqual(expect.arrayContaining([
    'Filtros do inventário: Só diferenças · Busca por nome ou tipo ativa', 'Inventário de objetos (1)',
    'View | V_INTERNA | Só no primeiro', 'Tabela em comum: LAB_COMPARACAO',
    'Coluna | Tipo no primeiro | Tipo no segundo | Presença',
    'DESCRICAO | VARCHAR(20) | VARCHAR(35) | Em ambos', 'MARCA | INTEGER | TIMESTAMP | Em ambos',
    'SO_COMERCIAL | INTEGER | — | Só no primeiro', 'SO_LABORATORIO | — | INTEGER | Só no segundo',
  ]));
  expect(filtered.join('\n')).not.toMatch(/vIeW|V_CLIENTES|TESTE_EDICAO|\bCHAVE\b/);
  await filter.clear();
  await differences.click();

  await view.swap.press('Enter');
  await expect(view.first).toHaveText('Laboratório');
  await expect(view.second).toHaveText('Comercial');
  await expect(view.table).toHaveText('LAB_COMPARACAO', wait);
  await expect(cells('objects', 'TESTE_EDICAO')).toHaveText(['Tabela', 'TESTE_EDICAO', 'Só no primeiro']);
  await expect(cells('objects', 'V_INTERNA')).toHaveText(['View', 'V_INTERNA', 'Só no segundo']);
  await expect(cells('columns', 'DESCRICAO')).toHaveText(['DESCRICAO', 'VARCHAR(35)', 'VARCHAR(20)', 'Em ambos']);
  await expect(cells('columns', 'MARCA')).toHaveText(['MARCA', 'TIMESTAMP', 'INTEGER', 'Em ambos']);
  await expect(cells('columns', 'SO_COMERCIAL')).toHaveText(['SO_COMERCIAL', '—', 'INTEGER', 'Só no segundo']);
  await expect(cells('columns', 'SO_LABORATORIO')).toHaveText(['SO_LABORATORIO', 'INTEGER', '—', 'Só no primeiro']);
  const inverted = await view.report('Laboratório', 'Comercial');
  expect(inverted).toEqual(expect.arrayContaining([
    'Tabela | LAB_COMPARACAO | Em ambos', 'Tabela | TESTE_EDICAO | Só no primeiro', 'View | V_INTERNA | Só no segundo',
    'DESCRICAO | VARCHAR(35) | VARCHAR(20) | Em ambos', 'MARCA | TIMESTAMP | INTEGER | Em ambos',
    'SO_COMERCIAL | — | INTEGER | Só no segundo', 'SO_LABORATORIO | INTEGER | — | Só no primeiro',
  ]));
  expect(inverted.join('\n')).not.toMatch(/\bCHAVE\b/);
  await switchCatalogAppearance(page, 'b');
  await evidence(page, 'comparacao-invertida', regions);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await view.columns.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await evidence(page, 'comparacao-celular', ['catalog-workarea']);

  await page.setViewportSize({ width: 1280, height: 720 });
  await bank('Comercial').click();
  await expect(tab).toHaveCount(0);
  await bank('Comercial').press('Shift+F10');
  await page.getByRole('menuitem', { name: 'Desconectar', exact: true }).click();
  await bank('Laboratório').click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await view.expectPeerRemoved();
});

test('extrai DDL e amostra por conexão, revisa e baixa o SQL sem executar no banco', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer dois bancos descartáveis.');
  test.setTimeout(130_000);
  await enterCatalogMember(page);
  const tree = page.getByTestId('connection-tree');
  const bank = (name: string) => tree.getByRole('button', { name, exact:true });
  const button = (name: string) => page.getByRole('button', { name, exact:true });
  const tab = (name: string) => page.getByRole('tab', { name, exact:true });
  await bank('Comercial').click();
  await button('Extrair metadados').click();
  const pick = page.getByRole('group', { name:'Disponíveis', exact:true });
  await expect(pick).toBeVisible({ timeout:25_000 });
  await pick.getByRole('searchbox').fill('clientes');
  await button('Adicionar Tabelas · CLIENTES').press('Enter');
  await pick.getByRole('searchbox').clear();
  await button('Adicionar grupo Views').click();
  await button('Remover grupo Views').click();
  await evidence(page,'extrator-objetos',['connection-tree','catalog-workarea']);
  await tab('Opções').click();
  await expect(page.getByRole('checkbox', { name:/Incluir dependências/ })).toBeChecked();
  await button('Gerar script').click();
  const output = page.locator('.meta-preview');
  await expect(output).toContainText('CREATE TABLE "CLIENTES"', { timeout:25_000 });
  await expect(output).toContainText('CREATE DOMAIN "D_NOME"');
  await expect(output).toContainText('IDX_CLIENTES_NOME');
  await expect(output).not.toContainText('INSERT INTO');
  await tab('Dados das tabelas').click();
  await page.getByRole('checkbox', { name:/CLIENTES$/ }).press('Space');
  await button('Gerar script').click();
  await expect(output).toContainText('INSERT INTO "CLIENTES"', { timeout:25_000 });
  await expect(output).toContainText('Comércio São José');
  await evidence(page,'extrator-saida',['catalog-workarea']);
  const script = await output.innerText();
  const file = page.waitForEvent('download');
  await button('Baixar .sql').click();
  const download = await file;
  expect(download.suggestedFilename()).toBe('metadados-Comercial.sql');
  expect(await readFile(await download.path(),'utf8')).toContain(script.trim());
  await page.evaluate(() => {
    let saved = '';
    Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{
      writeText: async (text:string) => { saved = text; }, readText: async () => saved,
    } });
  });
  await button('Copiar SQL').click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('INSERT INTO "CLIENTES"');
  await bank('Laboratório').click();
  await expect(output).toHaveCount(0);
  await expect(tab('Extrair metadados')).toHaveCount(0);
  await bank('Comercial').click();
  await expect(output).toContainText('Comércio São José');
  await switchCatalogAppearance(page, 'b');
  await page.setViewportSize({ width:390, height:844 });
  await tab('Metadados').click();
  await expect(button('Extrair todos')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  await page.locator('.meta-pane').first().scrollIntoViewIfNeeded();
  await expect.poll(() => page.locator('.catalog-tab-group[data-current="true"]').evaluate(group => {
    const strip = group.parentElement!.getBoundingClientRect();
    const tab = group.getBoundingClientRect();
    return tab.left >= strip.left - 1 && tab.right <= strip.right + 1;
  })).toBe(true);
  await evidence(page,'extrator-mobile',['catalog-workarea']);
  await tab('Extrair metadados').press('Delete');
  await expect(tab('Extrair metadados')).toHaveCount(0);
});

test('rola somente a lista da aba Objetos ao navegar até a última linha por teclado', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer o catálogo Firebird descartável.');
  await page.setViewportSize({ width: 1391, height: 740 });
  await page.goto('/');
  await submitWorkspaceLogin(page);
  await page.getByTestId('connection-tree').getByRole('button', { name: 'Laboratório', exact: true }).click();
  const tabs = page.getByRole('tablist', { name: 'Objetos abertos' });
  await tabs.getByRole('tab', { name: 'Objetos', exact: true }).click();

  const list = page.getByRole('region', { name: 'Lista de objetos do banco', exact: true });
  const heading = list.getByRole('columnheader', { name: 'Nome' });
  await expect(heading).toBeVisible();
  const headerTop = await heading.evaluate(element => element.getBoundingClientRect().top);
  await list.focus();
  await list.press('End');
  await expect.poll(() => list.evaluate(el => el.scrollTop > 0 && el.scrollHeight - el.clientHeight - el.scrollTop <= 1)).toBe(true);
  await expect.poll(() => heading.evaluate(element => element.getBoundingClientRect().top)).toBeCloseTo(headerTop, 0);
  expect(await page.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(1);

  const lastObject = list.getByRole('table').getByRole('row').last().getByRole('button');
  await expect(lastObject).toBeInViewport({ ratio: 1 });
  const name = (await lastObject.innerText()).trim();
  await lastObject.press('Enter');
  await expect(tabs.getByRole('tab', { name, exact: true })).toHaveAttribute('aria-selected', 'true');
});

test('monitor do banco atualiza somente sob demanda, isola conexões e descarta contagens em erro', async ({ page, baseURL }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os dois bancos descartáveis e o perfil restrito.');
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.clock.install();
  await page.goto('/');
  await submitWorkspaceLogin(page);
  const tree = page.getByTestId('connection-tree');
  const bank = (name: string) => tree.getByRole('button', { name, exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const strip = page.getByRole('tablist', { name: 'Objetos abertos' });
  const tab = strip.getByRole('tab', { name: 'Monitor do banco', exact: true });
  const monitor = page.getByRole('tabpanel', { name: 'Monitor do banco', exact: true });
  const refresh = monitor.getByRole('button', { name: 'Atualizar', exact: true });
  const counts = monitor.getByRole('region', { name: 'Contagens visíveis' });
  const time = counts.locator('time');
  const regions = ['connection-toolbar', 'catalog-workarea'];
  const wait = { timeout: 32_000 };
  async function sample(a: string, t: string) {
    await expect(counts.locator('dt')).toHaveText(['Conexões', 'Transações'], wait);
    await expect(counts.locator('dd')).toHaveText([a, t], wait);
    await expect(time).toContainText('UTC');
    const at = await time.getAttribute('datetime');
    expect(at && Number.isFinite(Date.parse(at))).toBe(true);
    return at!;
  }
  async function expand(name: string) {
    await bank(name).click();
    await bank('Expandir ' + name).press('Enter');
    await expect(page.getByTestId('connection-toolbar')).toContainText('Catálogo carregado', wait);
  }
  await bank('Comercial').click();
  await expect(button('Monitor do banco')).toHaveCount(0);
  await expand('Comercial');
  await button('Monitor do banco').press('Enter');
  await expect(tab).toBeFocused();
  await expect(monitor).toContainText('visíveis ao usuário Firebird neste banco');
  const original = await sample('0', '0');

  // Only in this disposable fixture. The helper validates its installation and 127.0.0.1.
  const env = process.env;
  const child = fork(resolve('e2e/support/monitor-native-check.mjs'), ['--hold-read-only'],
    { execArgv: [], silent: true, windowsHide: true });
  const exit = once(child, 'exit');
  const signal = () => Promise.race([once(child, 'message').then(([message]) => message), exit.then(() => 'exit')]);
  let idleStamp: string;
  try {
    const ready = signal();
    child.send({ host: '127.0.0.1', port: Number(env.E2E_FB_PROBE_PORT), database: env.E2E_FB_PROBE_DB,
      username: env.E2E_FB_PROBE_USER, password: env.E2E_FB_PROBE_PASSWORD, role: env.E2E_FB_PROBE_ROLE,
      libraryPath: env.E2E_FB_PROBE_LIBRARY });
    expect(await ready).toBe('ready');
    await page.clock.fastForward(125_000);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    expect(await sample('0', '0')).toBe(original);
    await refresh.press('Enter');
    const live = await sample('1', '1');
    expect(Date.parse(live)).toBeGreaterThan(Date.parse(original));
    await evidence(page, 'monitor-claro', regions);

    await expand('Laboratório');
    await expect(tab).toHaveCount(0);
    await bank('Laboratório').press('Shift+F10');
    await page.getByRole('menuitem', { name: 'Monitor do banco', exact: true }).press('Enter');
    const lab = await sample('0', '0');
    const idle = signal();
    child.send('rollback');
    expect(await idle).toBe('idle');
    await bank('Comercial').click();
    expect(await sample('1', '1')).toBe(live);
    await refresh.press('Space');
    idleStamp = await sample('1', '0');
    await switchCatalogAppearance(page, 'b');
    await evidence(page, 'monitor-escuro', regions);
    await page.setViewportSize({ width: 390, height: 844 });
    await counts.scrollIntoViewIfNeeded();
    await expect(counts.locator('dd').last()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await evidence(page, 'monitor-celular', regions);
    await bank('Laboratório').click();
    expect(await sample('0', '0')).toBe(lab);
    await bank('Comercial').click();
    expect(await sample('1', '0')).toBe(idleStamp);
  } finally {
    if (child.connected) child.send('release');
    const [code] = await exit;
    expect(code).toBe(0);
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route(new URL('/', baseURL).href, route => route.request().method() === 'POST'
    ? route.abort('connectionfailed') : route.continue(), { times: 1 });
  await refresh.click();
  await expect(monitor).toContainText('Monitor indisponível');
  await expect(counts).toHaveCount(0);
  await expect(monitor.locator('time')).toHaveCount(0);
  await evidence(page, 'monitor-falha', regions);
  await refresh.click();
  expect(Date.parse(await sample('0', '0'))).toBeGreaterThan(Date.parse(idleStamp));
  await tab.press('Delete');
  await expect(tab).toHaveCount(0);
  await expect(strip.getByRole('tab', { name: 'Visão geral' })).toBeFocused();
});

function queryLibrary(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Consultas salvas', exact: true });
  const action = (name: string) => dialog.getByRole('button', { name, exact: true });
  const trigger = page.getByRole('button', { name: 'Consultas salvas', exact: true });
  const source = page.getByRole('textbox', { name: 'Consulta SQL', exact: true });
  const input = dialog.getByLabel('Nome da consulta', { exact: true });
  const empty = dialog.getByText('Nenhuma consulta salva nesta conexão.', { exact: true });
  const objectTab = (name: string) => page.getByRole('tablist', { name: 'Objetos abertos' })
    .getByRole('tab', { name, exact: true });
  const bank = (name: string) => page.getByTestId('connection-tree').getByRole('button', { name, exact: true });
  async function editor(name: string) {
    await bank(name).click();
    await objectTab('Editor SQL').press('Enter');
    await expect(source).toBeVisible({ timeout: 25_000 });
  }
  async function open() {
    await expect(trigger).toBeEnabled();
    await trigger.press('Enter');
    await expect(input).toBeVisible();
  }
  async function close() {
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  async function save(name: string) {
    await input.fill(name);
    await input.press('Enter');
    await expect(action('Abrir ' + name)).toBeEnabled();
  }
  return { action, dialog, trigger, source, empty, editor, open, close, save, bank };
}

const exportTable = 'TESTE_EXPORTACAO';
const exportWait = { timeout: 25_000 };

test('detalhes da conexão preservam o catálogo e o foco ao fechar e reabrir nos dois bancos', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer Comercial e Laboratório descartáveis.');
  await enterCatalogMember(page);
  const tree = page.getByTestId('connection-tree');
  const bank = (name: string) => tree.getByRole('button', { name, exact: true });
  const details = tree.getByRole('region', { name: 'Detalhes da conexão', exact: true });
  const close = details.getByRole('button', { name: 'Fechar detalhes da conexão', exact: true });
  const label = { name: 'Ver detalhes da conexão', exact: true };
  const overview = page.getByRole('region', { name: 'Ações do banco' });
  const reopen = overview.getByRole('button', label);
  const menu = page.getByRole('menu');
  const menuItem = menu.getByRole('menuitem', label);
  const toolbar = page.getByTestId('connection-toolbar');
  const treeHeight = () => tree.locator('.catalog-tree-scroll').evaluate(node => node.clientHeight);

  await expect(close).toBeVisible();
  await bank('Comercial').click();
  await bank('Expandir Comercial').click();
  await expect(toolbar).toContainText('Catálogo carregado', { timeout: 25_000 });
  await expect(details).toContainText('Comercial');
  await expect(overview).toBeVisible();
  await expect(reopen).toHaveCount(0);
  await bank('Comercial').press('Shift+F10');
  await expect(menu).toBeVisible();
  await expect(menuItem).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  const before = await treeHeight();
  await close.click();
  await expect(details).toBeHidden();
  await expect(reopen).toBeFocused();
  await expect.poll(treeHeight).toBeGreaterThan(before);
  await expect(toolbar).toContainText('Catálogo carregado');
  await expect(bank('Recolher Comercial')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(close).toBeFocused();
  await expect(details).toContainText('Versão do servidor');
  await expect(reopen).toHaveCount(0);

  await page.keyboard.press('Space');
  await expect(reopen).toBeFocused();
  await bank('Laboratório').press('Shift+F10');
  await expect(details).toBeHidden();
  await expect(menuItem).toBeVisible();
  await menuItem.press('Enter');
  await expect(menu).toBeHidden();
  await expect(close).toBeFocused();
  await expect(details).toContainText('Laboratório');
  await expect(details).not.toContainText('Comercial');
  await expect(reopen).toHaveCount(0);
  await bank('Comercial').click();
  await expect(details).toContainText('Comercial');
  await expect(toolbar).toContainText('Catálogo carregado');
});

function dataExport(page: Page) {
  const trigger = page.getByRole('button', { name: 'Exportar dados', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Exportar dados', exact: true });
  const preview = dialog.locator('.fb-export-preview');
  const combo = (name: string) => dialog.getByRole('combobox', { name, exact: true });
  const flag = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const download = button('Baixar arquivo');
  const calls: string[] = [];
  let access: string;
  page.on('request', request => {
    const action = request.headers()['next-action'];
    if (action) calls.push(action);
  });

  async function open() {
    const mark = calls.length;
    await trigger.press('Enter');
    await expect(dialog).toBeVisible(exportWait);
    await expect(preview).toBeVisible(exportWait);
    access = calls[mark];
    expect(access).toBeTruthy();
  }
  async function choose(label: string, option: string) {
    await combo(label).click();
    await page.getByRole('option', { name: option, exact: true }).click();
    await expect(combo(label)).toHaveText(option);
  }
  async function blocked() {
    await expect(download).toBeDisabled();
    await expect(button('Copiar')).toBeDisabled();
  }
  function onlyAccessCheck(mark: number) {
    // Saving and copying should only repeat the local access check made on open.
    const issued = calls.slice(mark);
    expect(issued.length).toBeGreaterThan(0);
    expect(issued.every(id => id === access)).toBe(true);
  }
  async function copy(expected: string) {
    // Intercept writeText inside this test page. Never read or modify the OS clipboard.
    const captured = await page.evaluateHandle(() => {
      const writes: string[] = [];
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: async (text: string) => { writes.push(text); },
      } });
      return writes;
    });
    try {
      const mark = calls.length;
      await button('Copiar').press('Enter');
      await expect.poll(() => captured.evaluate(writes => writes.length), exportWait).toBe(1);
      onlyAccessCheck(mark);
      const [actual] = await captured.jsonValue();
      expect(Buffer.from(actual, 'utf8').equals(Buffer.from(expected, 'utf8'))).toBe(true);
    } finally { await captured.dispose(); }
  }
  async function save(filename: string) {
    await expect(download).toBeEnabled(exportWait);
    const shown = await preview.textContent();
    const mark = calls.length;
    const [file] = await Promise.all([page.waitForEvent('download', exportWait), download.press('Enter')]);
    expect(file.suggestedFilename()).toBe(filename);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(await file.path()));
    onlyAccessCheck(mark);
    expect(text.replaceAll('\r\n', '\n').trim()).toBe(shown?.replaceAll('\r\n', '\n').trim());
    return text;
  }
  async function close() {
    await button('Cancelar').click();
    await expect(dialog).toHaveCount(0);
  }
  return { dialog, trigger, preview, combo, flag, download, open, choose, blocked, save, copy, close, calls };
}

function exportStatements(text: string) {
  return text.split(/\r?\n/).filter(line => line && !line.startsWith('--'));
}

async function openExportTable(page: Page) {
  const tree = page.getByTestId('connection-tree');
  const node = (name: string) => tree.getByRole('button', { name, exact: true });
  await node('Comercial').click();
  await node('Expandir Comercial').click();
  await node('Tabelas').click();
  await node(exportTable).click();
  await page.getByRole('tablist', { name: 'Detalhes de ' + exportTable }).getByRole('tab', { name: 'Dados', exact: true }).click();
  const table = page.getByRole('table', { name: 'Dados de ' + exportTable, exact: true });
  const records = table.locator('tbody tr');
  await expect(records).toHaveCount(50, exportWait);
  return { table, records, node };
}

test('exporta dados da tabela em CSV e SQL com chave composta e apenas a amostra visível', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os bancos descartáveis da fixture.');
  test.setTimeout(150_000);
  await enterCatalogMember(page);
  const { records } = await openExportTable(page);
  await expect(page.getByText('Primeiras 50 linhas. Há mais registros no banco.', { exact: true })).toBeVisible();
  const sample = await records.evaluateAll(rows => rows.map(row =>
    Array.from(row.querySelectorAll('td'), cell => cell.textContent ?? '')));
  await records.nth(10).click();
  await expect(records.nth(10)).toHaveAttribute('aria-current', 'true');
  const x = dataExport(page);
  await x.open();
  await expect(x.combo('Formato')).toHaveText('INSERT');
  const filename = exportTable + '.sql';
  const insert = await x.save(filename);
  expect(insert).toContain('Há mais registros no banco.');
  const columns = '("CHAVE_A", "CHAVE_B", "ROTULO", "OBS")';
  const values = ([a, b, label, note]: string[]) => '(' + a + ', ' + b + ", '" + label.replaceAll("'", "''") +
    "', " + (note === 'NULL' ? 'NULL' : "'OK'") + ')';
  expect(exportStatements(insert)).toEqual(sample.map(row => 'INSERT INTO "TESTE_EXPORTACAO" ' + columns + ' VALUES ' + values(row) + ';'));
  expect(insert).toContain("d''Ávila; \"café\"");
  const current = x.dialog.getByRole('checkbox', { name: /Somente o registro atual$/ });
  await current.press('Space');
  await expect(current).toBeChecked();
  expect(exportStatements(await x.save(filename))).toEqual([exportStatements(insert)[10]]);
  await current.press('Space');

  await x.choose('Formato', 'CSV');
  const csv = await x.save(exportTable + '.csv');
  await x.copy(csv);
  const quoted = (value: string) => value === 'NULL' ? '\\N' : '"' + value.replaceAll('"', '""') + '"';
  expect(csv.trimEnd().split(/\r?\n/)).toEqual([
    '"CHAVE_A";"CHAVE_B";"ROTULO";"OBS"', ...sample.map(row => row.map(quoted).join(';')),
  ]);
  expect(csv).toContain(';\\N');
  expect(csv).toContain("d'Ávila; \"\"café\"\"");

  await x.choose('Formato', 'UPDATE');
  for (const key of ['CHAVE_A', 'CHAVE_B']) {
    await expect(x.flag('W · ' + key)).toBeChecked();
    await expect(x.flag('U · ' + key)).not.toBeChecked();
  }
  await x.flag('W · CHAVE_B').press('Space');
  await x.blocked();
  await expect(x.preview).toContainText('chave primária ou única completa');
  await evidence(page, 'exportacao-chave-incompleta', []);
  await x.flag('W · CHAVE_B').press('Space');
  const updates = exportStatements(await x.save(filename));
  expect(updates).toEqual(sample.map(([a, b, label, note]) =>
    'UPDATE "TESTE_EXPORTACAO" SET "ROTULO" = ' + "'" + label.replaceAll("'", "''") + "'" +
    ', "OBS" = ' + (note === 'NULL' ? 'NULL' : "'OK'") + ' WHERE "CHAVE_A" = ' + a + ' AND "CHAVE_B" = ' + b + ';'));
  await evidence(page, 'exportacao-update', []);

  await x.choose('Formato', 'UPDATE OR INSERT');
  for (const key of ['CHAVE_A', 'CHAVE_B']) {
    await expect(x.flag('I · ' + key)).toBeChecked();
    await expect(x.flag('M · ' + key)).toBeChecked();
  }
  await x.flag('M · CHAVE_A').press('Space');
  await x.blocked();
  await expect(x.preview).toContainText('chave primária ou única completa');
  await x.flag('M · CHAVE_A').press('Space');
  expect(exportStatements(await x.save(filename))).toEqual(sample.map(row =>
    'UPDATE OR INSERT INTO "TESTE_EXPORTACAO" ' + columns + ' VALUES ' + values(row) + ' MATCHING ("CHAVE_A", "CHAVE_B");'));
  await x.close();
  await expect(records).toHaveCount(50);
  const filter = page.getByLabel('Filtrar na amostra', { exact: true });
  await filter.fill(sample[10][2]);
  await expect(records).toHaveCount(1);
  await x.open();
  expect(exportStatements(await x.save(filename))).toEqual([exportStatements(insert)[10]]);
  await x.close();
  await filter.fill('sem-registros-na-amostra');
  await expect(x.trigger).toBeDisabled();
});

test('exporta dados de Resultado sem executar o script, mapeia a tabela de destino e recusa alias e JOIN', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os bancos descartáveis da fixture.');
  test.setTimeout(150_000);
  await enterCatalogMember(page);
  const q = queryLibrary(page);
  await q.editor('Comercial');
  await switchCatalogAppearance(page, 'b');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
  const x = dataExport(page);
  const grid = page.getByRole('table', { name: 'Resultado da consulta SQL', exact: true });
  const tabs = page.getByRole('tablist', { name: 'Consulta e resultado' });
  const query = tabs.getByRole('tab', { name: 'Consulta', exact: true });
  const results = tabs.getByRole('tab', { name: 'Resultado', exact: true });
  for (const invalid of [
    'SELECT CHAVE_A AS CODIGO FROM TESTE_EXPORTACAO',
    'SELECT * FROM TESTE_EXPORTACAO JOIN CLIENTES ON CHAVE_B = ID',
    'SELECT FIRST 51 * FROM TESTE_EXPORTACAO',
  ]) {
    const mark = x.calls.length;
    await q.source.fill(invalid);
    await q.source.press('Control+Enter');
    await expect(q.source).toHaveAttribute('aria-invalid', 'true');
    await expect(query).toHaveAttribute('aria-selected', 'true');
    await expect(grid).toHaveCount(0);
    await expect(x.trigger).toHaveCount(0);
    expect(x.calls.length).toBe(mark);
  }
  const select = 'SELECT FIRST 2 CHAVE_B, ROTULO FROM TESTE_EXPORTACAO ORDER BY ROTULO;';
  await q.source.fill(select);
  const beforeExecution = x.calls.length;
  await q.source.press('Control+Enter');
  await expect(results).toHaveAttribute('aria-selected', 'true');
  await expect(grid.locator('tbody tr')).toHaveCount(2, exportWait);
  const readAction = x.calls[beforeExecution];
  expect(readAction).toBeTruthy();
  await expect(page.getByText('Primeiras 2 linhas. Há mais registros no banco.', { exact: true })).toBeVisible();
  await x.open();
  await x.blocked();
  await expect(x.preview).toContainText('Selecione a tabela de destino');
  await x.choose('Formato', 'CSV');
  expect((await x.save('Resultado_SQL.csv')).trimEnd().split(/\r?\n/)).toEqual([
    '"CHAVE_B";"ROTULO"', '"1";"Lote 01 d\'Ávila; ""café"""', '"2";"Lote 02 d\'Ávila; ""café"""',
  ]);
  await x.choose('Formato', 'INSERT');
  await x.choose('Tabela de destino', 'CLIENTES');
  await expect(x.combo('Destino de CHAVE_B')).toBeEnabled(exportWait);
  await x.choose('Destino de CHAVE_B', 'ID');
  await x.choose('Destino de ROTULO', 'NOME');
  await expect(x.flag('I · CHAVE_B')).toBeChecked();
  await expect(x.flag('I · ROTULO')).toBeChecked();
  await expect(x.dialog).toContainText('Limite de 2.');
  const mapped = await x.save('CLIENTES.sql');
  await x.copy(mapped);
  expect(exportStatements(mapped)).toEqual([
    "INSERT INTO \"CLIENTES\" (\"ID\", \"NOME\") VALUES (1, 'Lote 01 d''Ávila; \"café\"');",
    "INSERT INTO \"CLIENTES\" (\"ID\", \"NOME\") VALUES (2, 'Lote 02 d''Ávila; \"café\"');",
  ]);
  await evidence(page, 'exportacao-resultado-mapeado-escuro', []);
  await x.choose('Formato', 'UPDATE');
  await expect(x.flag('W · CHAVE_B')).toBeChecked();
  await expect(x.flag('U · ROTULO')).toBeChecked();
  expect(exportStatements(await x.save('CLIENTES.sql'))).toEqual([
    "UPDATE \"CLIENTES\" SET \"NOME\" = 'Lote 01 d''Ávila; \"café\"' WHERE \"ID\" = 1;",
    "UPDATE \"CLIENTES\" SET \"NOME\" = 'Lote 02 d''Ávila; \"café\"' WHERE \"ID\" = 2;",
  ]);
  await x.choose('Formato', 'UPDATE OR INSERT');
  await expect(x.flag('M · CHAVE_B')).toBeChecked();
  expect(exportStatements(await x.save('CLIENTES.sql'))).toEqual([
    "UPDATE OR INSERT INTO \"CLIENTES\" (\"ID\", \"NOME\") VALUES (1, 'Lote 01 d''Ávila; \"café\"') MATCHING (\"ID\");",
    "UPDATE OR INSERT INTO \"CLIENTES\" (\"ID\", \"NOME\") VALUES (2, 'Lote 02 d''Ávila; \"café\"') MATCHING (\"ID\");",
  ]);
  await x.choose('Formato', 'UPDATE');
  await x.choose('Tabela de destino', exportTable);
  await x.blocked();
  await expect(x.preview).toContainText(/chave/i, exportWait);
  await x.close();
  expect(x.calls.filter(id => id === readAction)).toHaveLength(1);
  await query.click();
  await expect(q.source).toHaveValue(select);
  await q.source.fill('SELECT ID, NOME FROM CLIENTES ORDER BY ID;');
  await q.source.press('Control+Enter');
  await expect(grid).toContainText('Comércio São José', exportWait);
  await expect(grid.locator('tbody tr')).toHaveCount(1);
  await expect(grid).not.toContainText('Lote');
});

test('plano e desempenho distinguem preparo e execução sem reler dados ao navegar entre abas e bancos', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os dois bancos descartáveis da fixture.');
  test.setTimeout(150_000);
  const wait = { timeout: 25_000 };
  await enterCatalogMember(page);
  const { source, editor, bank } = queryLibrary(page);
  await editor('Comercial');
  const tabs = page.getByRole('tablist', { name: 'Consulta e resultado', exact: true });
  const tab = (name: string) => tabs.getByRole('tab', { name, exact: true });
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const grid = page.getByRole('table', { name: 'Resultado da consulta SQL', exact: true });
  const plan = page.getByRole('region', { name: 'Plano de execução', exact: true });
  const tree = plan.getByRole('tree', { name: 'Operações do plano', exact: true });
  const raw = plan.getByLabel('Plano bruto do Firebird', { exact: true });
  const performance = page.getByRole('region', { name: 'Desempenho da consulta', exact: true });
  const metric = (label: string) => performance.getByText(label, { exact: true }).locator('xpath=following-sibling::dd[1]');
  const reads = performance.getByRole('table', { name: 'Leituras por tabela', exact: true });
  const sample = 'SELECT FIRST 2 * FROM TESTE_EXPORTACAO;';
  const indexed = 'SELECT ID, NOME FROM CLIENTES WHERE ID = 1;';
  const regions = ['catalog-workarea'];
  const calls: string[] = [];
  page.on('request', request => {
    const id = request.headers()['next-action'];
    if (id) calls.push(id);
  });

  async function key(from: string, shortcut: string, to: string) {
    await tab(from).press(shortcut);
    await expect(tab(to)).toHaveAttribute('aria-selected', 'true');
    await expect(tab(to)).toBeFocused();
  }
  async function rawPlan(table: string, access: RegExp) {
    await expect(plan).toBeVisible(wait);
    await button('Plano bruto').click();
    await expect(button('Plano bruto')).toHaveAttribute('aria-pressed', 'true');
    await expect(raw).toContainText(table);
    await expect(raw).toContainText(access);
    await expect(raw).not.toContainText('Pesquisa Açucena');
    await expect(raw).not.toContainText('Comércio São José');
  }
  async function tableReads(table: string, mode: 'scan' | 'index') {
    await expect(reads.getByRole('columnheader')).toHaveText(['Tabela', 'Sequenciais', 'Indexadas'], wait);
    const row = reads.getByRole('row').filter({ has: page.getByRole('rowheader', { name: table, exact: true }) });
    const totals = row.getByRole('cell');
    const integer = /^\d+(?:\.\d{3})*$/;
    await expect(totals).toHaveText([integer, integer]);
    const [sequential, indexed] = (await totals.allTextContents()).map(value => Number(value.trim().replaceAll('.', '')));
    if (mode === 'scan') {
      expect(sequential).toBeGreaterThanOrEqual(3);
      expect(indexed).toBe(0);
    } else {
      expect(sequential).toBe(0);
      expect(indexed).toBeGreaterThanOrEqual(1);
    }
  }
  async function preparedOnly() {
    await expect(plan).toContainText('Consulta apenas preparada.', wait);
    await key('Plano', 'ArrowLeft', 'Resultado');
    await expect(page.getByRole('tabpanel', { name: 'Resultado', exact: true }))
      .toContainText(/Execute uma consulta para ver o resultado|Consulta apenas preparada/);
    await expect(grid).toHaveCount(0);
    await expect(button('Exportar dados')).toHaveCount(0);
    await key('Resultado', 'End', 'Desempenho');
    await expect(performance).toContainText('Consulta apenas preparada.', wait);
    await expect(metric('Duração')).toHaveCount(0);
    await expect(metric('Linhas retornadas')).toHaveCount(0);
    await expect(reads).toHaveCount(0);
    await key('Desempenho', 'Home', 'Consulta');
  }

  await expect(tabs.getByRole('tab')).toHaveText(['Consulta', 'Resultado', 'Plano', 'Desempenho']);
  await source.fill('SELECT * FROM TESTE_EXPORTACAO JOIN CLIENTES ON CHAVE_B = ID');
  await button('Preparar plano').press('Enter');
  await expect(source).toHaveAttribute('aria-invalid', 'true');
  await expect(tab('Consulta')).toHaveAttribute('aria-selected', 'true');
  expect(calls).toHaveLength(0);

  await source.fill(sample);
  const beforePrepare = calls.length;
  await button('Preparar plano').press('Enter');
  await expect(tab('Plano')).toHaveAttribute('aria-selected', 'true');
  await expect(tree).toContainText('TESTE_EXPORTACAO', wait);
  await expect(tree).toContainText('Varredura completa');
  const prepareAction = calls[beforePrepare];
  expect(prepareAction).toBeTruthy();
  await expect(button('Árvore')).toHaveAttribute('aria-pressed', 'true');
  const root = tree.getByRole('treeitem').first();
  await root.press('ArrowLeft');
  await expect(root).toHaveAttribute('aria-expanded', 'false');
  await root.press('ArrowRight');
  await expect(root).toHaveAttribute('aria-expanded', 'true');
  await root.press('End');
  await expect(tree.getByRole('treeitem').last()).toBeFocused();
  await page.keyboard.press('Home');
  await expect(root).toBeFocused();
  await evidence(page, 'plano-arvore-claro', regions);
  await rawPlan('TESTE_EXPORTACAO', /NATURAL|FULL SCAN/i);
  await preparedOnly();
  await expect(source).toHaveValue(sample);

  const beforeExecute = calls.length;
  await source.press('Control+Enter');
  await expect(tab('Resultado')).toHaveAttribute('aria-selected', 'true');
  await expect(grid.locator('tbody tr')).toHaveCount(2, wait);
  const executeAction = calls[beforeExecute];
  expect(executeAction).toBeTruthy();
  expect(executeAction).not.toBe(prepareAction);
  expect(calls.slice(0, beforeExecute)).not.toContain(executeAction);
  await expect(grid).toContainText('Lote');
  await key('Resultado', 'ArrowRight', 'Plano');
  await rawPlan('TESTE_EXPORTACAO', /NATURAL|FULL SCAN/i);
  await expect(plan).not.toContainText('Consulta apenas preparada.');
  await key('Plano', 'ArrowRight', 'Desempenho');
  await expect(metric('Duração')).toHaveText(/^(?:<\s*)?\d+(?:\.\d{3})*(?:,\d+)?\s*ms$/, wait);
  await expect(metric('Linhas retornadas')).toHaveText('2');
  await expect(metric('Limite')).toHaveText('2');
  await expect(performance).toContainText('1 linha extra');
  await tableReads('TESTE_EXPORTACAO', 'scan');
  await evidence(page, 'desempenho-amostra-claro', regions);
  await key('Desempenho', 'ArrowRight', 'Consulta');
  await expect(source).toHaveValue(sample);
  await key('Consulta', 'ArrowLeft', 'Desempenho');
  await expect(metric('Linhas retornadas')).toHaveText('2', wait);
  expect(calls.filter(id => id === prepareAction)).toHaveLength(1);
  expect(calls.filter(id => id === executeAction)).toHaveLength(1);

  await editor('Laboratório');
  await expect(source).not.toHaveValue(sample);
  await expect(plan).toHaveCount(0);
  await expect(reads).toHaveCount(0);
  await switchCatalogAppearance(page, 'b');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'cm-dark');
  await source.fill(indexed);
  await button('Executar consulta').click();
  await expect(tab('Resultado')).toHaveAttribute('aria-selected', 'true');
  await expect(grid).toContainText('Pesquisa Açucena', wait);
  await expect(grid.locator('tbody tr')).toHaveCount(1);
  await tab('Plano').click();
  await rawPlan('CLIENTES', /Index\s+"RDB\$PRIMARY\d+"\s+Unique Scan/i);
  await expect(raw).not.toContainText('TESTE_EXPORTACAO');
  await evidence(page, 'plano-indice-escuro', regions);
  await page.setViewportSize({ width: 390, height: 844 });
  await key('Plano', 'End', 'Desempenho');
  await expect(metric('Linhas retornadas')).toHaveText('1', wait);
  await expect(metric('Limite')).toHaveText('50');
  await expect(performance).not.toContainText('1 linha extra');
  await tableReads('CLIENTES', 'index');
  await expect(reads).not.toContainText('TESTE_EXPORTACAO');
  await performance.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await evidence(page, 'desempenho-celular-escuro', regions);
  await key('Desempenho', 'ArrowLeft', 'Plano');
  await button('Árvore').click();
  await expect(tree).toContainText('CLIENTES', wait);
  await expect(tree).toContainText('Busca única por índice');
  await tree.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await evidence(page, 'plano-celular-escuro', regions);

  await page.setViewportSize({ width: 1280, height: 720 });
  await bank('Comercial').click();
  await expect(tab('Desempenho')).toHaveAttribute('aria-selected', 'true');
  await expect(metric('Linhas retornadas')).toHaveText('2', wait);
  await tab('Resultado').click();
  await expect(grid.locator('tbody tr')).toHaveCount(2, wait);
  await expect(grid).not.toContainText('Pesquisa Açucena');
  await tab('Consulta').click();
  await expect(source).toHaveValue(sample);
  await source.fill(indexed);
  await button('Preparar plano').click();
  await preparedOnly();
  await bank('Laboratório').click();
  await tab('Resultado').click();
  await expect(grid).toContainText('Pesquisa Açucena', wait);
  expect(calls.filter(id => id === prepareAction)).toHaveLength(2);
  expect(calls.filter(id => id === executeAction)).toHaveLength(2);
});

test('diagnóstico de junção em view, ordenação e falha durante a obtenção das linhas', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer as views da fixture de diagnóstico.');
  test.setTimeout(110_000);
  const wait = { timeout: 25_000 };
  await enterCatalogMember(page);
  const { source, editor } = queryLibrary(page);
  await editor('Comercial');
  const tabs = page.getByRole('tablist', { name:'Consulta e resultado' });
  const pane = (name: string) => tabs.getByRole('tab', { name, exact:true });
  const plan = page.getByRole('tree', { name:'Operações do plano' });
  const counts = page.getByRole('table', { name:'Leituras por tabela' });
  const grid = page.getByRole('table', { name:'Resultado da consulta SQL' });
  const regions = ['catalog-workarea'];
  await source.fill('SELECT * FROM V_ITENS;');
  await source.press('Control+Enter');
  await expect(grid.locator('tbody tr')).toHaveCount(1, wait);
  await pane('Plano').click();
  await expect(plan).toContainText('Junção', wait);
  await expect(plan).toContainText('CLIENTES');
  await expect(plan).toContainText('PEDIDOS');
  await evidence(page, 'plano-juncao', regions);
  await pane('Desempenho').click();
  await expect(counts.getByRole('rowheader')).toHaveCount(2, wait);
  await expect(counts).toContainText('CLIENTES');
  await expect(counts).toContainText('PEDIDOS');
  await evidence(page, 'desempenho-juncao', regions);
  await pane('Consulta').click();
  await source.fill('SELECT FIRST 1 * FROM TESTE_EXPORTACAO ORDER BY ROTULO;');
  await source.press('Control+Enter');
  await expect(grid.locator('tbody tr')).toHaveCount(1, wait);
  await pane('Plano').click();
  await expect(plan).toContainText('Ordenação', wait);
  await pane('Desempenho').click();
  await expect(counts.getByRole('cell')).toHaveText(['53','0'], wait);
  await pane('Consulta').click();
  await source.fill('SELECT * FROM V_FALHA;');
  await page.getByRole('button', { name:'Preparar plano', exact:true }).click();
  await expect(plan).toBeVisible(wait);
  await pane('Consulta').click();
  await source.press('Control+Enter');
  await expect(page.getByRole('tabpanel', { name:'Resultado', exact:true })).toContainText('Falha na consulta', wait);
  await expect(grid).toHaveCount(0);
  await pane('Desempenho').click();
  await expect(counts).toHaveCount(0);
  await pane('Plano').click();
  await expect(plan).toHaveCount(0);
  await pane('Consulta').click();
  await expect(source).toHaveValue('SELECT * FROM V_FALHA;');
});

test('consultas salvas são explícitas, privadas da conexão e restauram apenas o texto, sem executar', async ({ page }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os bancos descartáveis da fixture.');
  test.setTimeout(130_000);
  await page.setViewportSize({ width: 1280, height: 720 });
  const q = queryLibrary(page);
  const title = 'Clientes por código';
  const renamed = 'Clientes ativos';
  const sql = "SELECT FIRST 5 ID, NOME\nFROM CLIENTES WHERE ID = 1;";
  const draft = 'SELECT ID FROM PEDIDOS;';
  const tabs = page.getByRole('tablist', { name: 'Consulta e resultado' });
  const query = tabs.getByRole('tab', { name: 'Consulta', exact: true });
  const result = tabs.getByRole('tab', { name: 'Resultado', exact: true });
  const grid = page.getByRole('table', { name: 'Resultado da consulta SQL' });
  const regions = ['catalog-workarea'];
  await page.goto('/');
  await submitWorkspaceLogin(page);
  await q.editor('Comercial');

  // Track action ids only. The execution marker is learned from the explicit Ctrl+Enter below.
  const calls: string[] = [];
  page.on('request', request => {
    const id = request.headers()['next-action'];
    if (id) calls.push(id);
  });
  await q.source.fill(sql);
  await q.open();
  await expect(q.empty).toBeVisible();
  await q.save(title);
  await evidence(page, 'consultas-salvas-claro', regions);
  await q.action('Renomear ' + title).press('Enter');
  await q.dialog.getByLabel('Novo nome', { exact: true }).fill(renamed);
  await q.action('Confirmar renomeação').click();
  await expect(q.action('Abrir ' + renamed)).toBeEnabled();
  await q.close();
  await expect(q.source).toHaveValue(sql);
  await expect(query).toHaveAttribute('aria-selected', 'true');
  await q.editor('Laboratório');
  await q.open();
  await expect(q.empty).toBeVisible();
  await q.close();

  await page.reload();
  await q.editor('Comercial');
  await switchCatalogAppearance(page, 'b');
  await q.source.fill(draft);
  await q.open();
  await q.action('Abrir ' + renamed).press('Enter');
  await expect(q.action('Substituir rascunho')).toBeEnabled();
  await evidence(page, 'consultas-substituir-escuro', regions);
  await q.action('Cancelar').click();
  await q.close();
  await expect(q.source).toHaveValue(draft);
  await q.open();
  await q.action('Abrir ' + renamed).click();
  await q.action('Substituir rascunho').press('Enter');
  await expect(q.source).toHaveValue(sql);
  await expect(q.source).toBeFocused();
  await expect(query).toHaveAttribute('aria-selected', 'true');
  await result.click();
  await expect(grid).toHaveCount(0);
  await expect(page.getByText('Execute uma consulta para ver o resultado.', { exact: true })).toBeVisible();
  await query.click();
  await expect(q.source).toBeEnabled();
  const actionIndex = calls.length;
  await q.source.press('Control+Enter');
  await expect(grid).toContainText('Comércio São José');
  const execution = calls[actionIndex];
  expect(execution).toBeTruthy();
  expect(calls.filter(id => id === execution)).toHaveLength(1);
  await query.click();
  await q.open();
  await q.action('Abrir ' + renamed).click();
  await expect(q.dialog).toHaveCount(0);
  await result.click();
  await expect(page.getByText('Execute uma consulta para ver o resultado.', { exact: true })).toBeVisible();
  await query.click();
  await page.setViewportSize({ width: 390, height: 844 });
  await q.open();
  await evidence(page, 'consultas-salvas-celular', regions);
  expect(await q.dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const typed = q.dialog.getByLabel('Nome da consulta', { exact: true });
  await typed.fill('Em edição');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(typed).toHaveValue('Em edição');
  await q.action('Excluir ' + renamed).press('Enter');
  await q.action('Cancelar').press('Enter');
  await q.action('Excluir ' + renamed).click();
  await q.action('Confirmar exclusão').click();
  await expect(q.empty).toBeVisible();
  await q.close();
  await expect(q.source).toHaveValue(sql);
  await q.open();
  await expect(q.empty).toBeVisible();
  expect(calls.filter(id => id === execution)).toHaveLength(1);
});

test('na raiz, explora dois bancos por teclado, consulta tabelas e views e preserva as abas por conexão',
  { tag: '@revoga-conexao' }, async ({ page, browser, baseURL }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer os dois bancos descartáveis da fixture.');
  test.setTimeout(210_000);
  await page.goto('/explorador');
  await expect(page).toHaveURL(new URL('/login',baseURL).href);
  await submitWorkspaceLogin(page);
  await expect(page).toHaveURL(new URL('/',baseURL).href);
  await page.goto('/explorador');
  await expect(page).toHaveURL(new URL('/',baseURL).href);
  const tree = page.getByTestId('connection-tree');
  const btn = (name: string) => tree.getByRole('button',{name,exact:true});
  const branch = (name: string) => tree.getByTestId('tree-connection').filter({has:page.getByRole('button',{name,exact:true})});
  const obj = (db:string,name:string) => branch(db).getByRole('button',{name,exact:true});
  const tabs = page.getByRole('tablist',{name:'Objetos abertos'});
  async function objectTab(name:string) { await tabs.getByRole('tab',{name,exact:true}).click(); }
  await btn('Comercial').click();
  await expect(btn('Expandir Comercial')).toHaveAttribute('aria-expanded','false');
  await btn('Expandir Comercial').press('Enter');
  await expect(obj('Comercial','Tabelas')).toBeVisible({timeout:20_000});
  await obj('Comercial','Tabelas').click();
  await expect(obj('Comercial','CLIENTES')).toBeVisible();
  await expect(tree.getByText(/^(Pacotes|Packages|Scripts)$/)).toHaveCount(0);
  const regions=['connection-tree','connection-toolbar','database-overview','connection-details','catalog-workarea'];
  await evidence(page,'workspace-claro',regions);
  await switchCatalogAppearance(page);
  await btn('Comercial').press('Shift+F10');
  await expect(page.getByRole('menuitem',{name:'Abrir editor SQL'})).toBeFocused();
  await expect(page.getByRole('menuitem',{name:'Testar conexão'})).toBeVisible();
  await evidence(page,'workspace-escuro',regions);
  await page.keyboard.press('Escape');
  await obj('Comercial','CLIENTES').click();
  const sub = (name:string) => page.getByRole('tablist',{name:'Detalhes de CLIENTES'}).getByRole('tab',{name,exact:true});
  await expect(sub('Colunas')).toBeVisible({timeout:20_000});
  await sub('Dependências').click();
  await expect(page.getByRole('table', { name:'Dependências de CLIENTES' })).toContainText('PEDIDOS');
  await sub('Mestre/detalhe').click();
  await expect(page.getByRole('table', { name:'Registros relacionados de PEDIDOS' })).toContainText('CLIENTE_ID');
  await evidence(page,'relacionamento',['object-workspace']);
  await sub('Dados').click();
  const data = page.getByRole('table',{name:'Dados de CLIENTES'});
  await expect(data).toContainText('Comércio São José');
  await evidence(page,'tabela-dados',['connection-tree','connection-details','object-toolbar','object-grid','object-workspace']);
  await obj('Comercial','Views').click();
  await obj('Comercial','V_CLIENTES').click();
  await expect(page.getByRole('tablist',{name:'Detalhes de V_CLIENTES'})).toBeVisible();
  await objectTab('CLIENTES');
  await expect(data).toContainText('Comércio São José');
  await btn('Laboratório').click();
  await btn('Expandir Laboratório').click();
  await obj('Laboratório','Tabelas').click();
  await obj('Laboratório','CLIENTES').click();
  await sub('Dados').click();
  await expect(data).toContainText('Pesquisa Açucena');
  await btn('Comercial').click();
  await expect(data).toContainText('Comércio São José');
  await expect(data).not.toContainText('Pesquisa Açucena');
  await objectTab('Editor SQL');
  const sql = page.getByLabel('Consulta SQL',{exact:true});
  await sql.fill("SELECT NOME FROM CLIENTES WHERE ID = 1 ORDER BY NOME");
  await sql.press('Control+Enter');
  const sqlTabs = page.getByRole('tablist',{name:'Consulta e resultado'});
  await expect(sqlTabs.getByRole('tab',{name:'Resultado'})).toHaveAttribute('aria-selected','true');
  await expect(page.getByRole('table',{name:'Resultado da consulta SQL'})).toContainText('Comércio São José');
  await sqlTabs.getByRole('tab',{name:'Consulta'}).click();
  await expect(sql).toHaveValue("SELECT NOME FROM CLIENTES WHERE ID = 1 ORDER BY NOME");
  await sql.fill('DELETE FROM CLIENTES');
  await sql.press('Control+Enter');
  await expect(sql).toBeFocused();
  await expect(sql).toHaveAttribute('aria-invalid','true');
  await expect(page.getByRole('alert').filter({hasText:'SELECT'})).toBeVisible();
  await objectTab('CLIENTES');
  await page.getByRole('button',{name:'Atualizar CLIENTES'}).click();
  await expect(data).toContainText('Comércio São José');
  await page.keyboard.press('Control+k');
  const filter=page.getByLabel('Filtrar conexões e objetos');
  await expect(filter).toBeFocused();
  await filter.fill('V_CLIENTES');
  await expect(obj('Comercial','V_CLIENTES')).toBeVisible();
  await filter.fill('');
  await page.setViewportSize({width:390,height:844});
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await objectTab('Editor SQL');
  await sql.fill('SELECT NOME FROM CLIENTES');
  await sql.press('Control+Enter');
  await expect(page.getByRole('table',{name:'Resultado da consulta SQL'})).toContainText('Comércio São José');
  await sqlTabs.getByRole('tab',{name:'Consulta'}).click();
  await objectTab('CLIENTES');
  async function loadComparison(target: Page) {
    await target.goto('/');
    const peer = (name: string) => target.getByTestId('connection-tree').getByRole('button', { name, exact: true });
    for (const name of ['Comercial', 'Laboratório']) {
      await peer(name).click();
      await peer('Expandir ' + name).click();
      await expect(target.getByTestId('connection-toolbar')).toContainText('Catálogo carregado', { timeout: 25_000 });
    }
    await target.getByRole('button', { name: 'Comparar estrutura', exact: true }).click();
    const comparison = structureComparison(target);
    await comparison.run('Laboratório', 'Comercial');
    return { comparison, peer };
  }
  // Reactivating a hidden comparison and downloading from a visible one must work independently.
  const comparer = await page.context().newPage();
  const { comparison, peer } = await loadComparison(comparer);
  await comparer.getByRole('tab', { name: 'Visão geral', exact: true }).click();
  const savedPage = await page.context().newPage();
  await savedPage.goto('/');
  const library = queryLibrary(savedPage);
  await library.editor('Comercial');
  await library.source.fill('SELECT ID FROM CLIENTES;');
  await library.open();
  await library.save('Antes da revogação');
  await library.close();
  const exporting = await page.context().newPage();
  const rowPage = await page.context().newPage();
  const adminContext = await browser.newContext({baseURL});
  try {
    const admin = await adminContext.newPage();
    await login(admin, 'Administrator', process.env.E2E_ADMIN_PASSWORD!);
    await admin.getByRole('button',{name:'Ações de Comercial'}).click();
    await admin.getByRole('menuitem',{name:'Editar registro'}).click();
    const dialog=admin.getByRole('dialog',{name:'Editar registro'});
    await dialog.getByText('L. Costa',{exact:true}).click();
    // The data export is already prepared in its own page when the administrator revokes access.
    await rowPage.goto('/');
    const opened = await openExportTable(rowPage);
    const rowExport = dataExport(rowPage);
    await rowExport.open();
    await expect(rowExport.download).toBeEnabled(exportWait);
    // Prepare the foreground report last, immediately before revocation, well within its polling interval.
    await exporting.bringToFront();
    const active = await loadComparison(exporting);
    await active.comparison.report('Laboratório', 'Comercial');
    let unauthorizedDownloads = 0;
    exporting.on('download', () => { unauthorizedDownloads++; });
    rowPage.on('download', () => { unauthorizedDownloads++; });
    await dialog.getByRole('button',{name:'Salvar conexão'}).click();
    await expect(dialog).toHaveCount(0);
    await active.comparison.rejectRevokedDownload();
    await expect(active.peer('Comercial')).toHaveCount(0);
    await rowExport.download.press('Enter');
    await expect(rowExport.dialog).toHaveCount(0, exportWait);
    await expect(opened.node('Comercial')).toHaveCount(0, exportWait);
    await expect(opened.node('Laboratório')).toBeVisible();
    await expect(opened.table).toHaveCount(0);
    await library.trigger.click();
    await expect(library.bank('Comercial')).toHaveCount(0);
    await expect(library.dialog).toHaveCount(0);
    await expect(library.source).toHaveCount(0);
    await expect(library.bank('Laboratório')).toBeVisible();
    await objectTab('Editor SQL');
    await sqlTabs.getByRole('tab',{name:'Resultado'}).click();
    await expect(btn('Comercial')).toHaveCount(0);
    await expect(btn('Laboratório')).toBeVisible();
    await expect(page.getByText('Comércio São José',{exact:true})).toHaveCount(0);
    await comparer.getByRole('tab', { name: 'Comparar estrutura', exact: true }).click();
    await comparison.expectPeerRemoved();
    await expect(peer('Comercial')).toHaveCount(0);
    expect(unauthorizedDownloads).toBe(0);
  } finally { await rowPage.close(); await exporting.close(); await savedPage.close(); await comparer.close(); await adminContext.close(); }
  await page.goto('/convites');
  await expect(page).toHaveURL(new URL('/',baseURL).href);
});

test('apresenta as abas de cada tipo, seções vazias e recuperação de uma falha de leitura', async ({ page, baseURL }) => {
  test.skip(!process.env.E2E_FB_SECOND_DB, 'Requer o catálogo Firebird descartável.');
  test.setTimeout(150_000);
  await page.goto('/login');
  await submitWorkspaceLogin(page);

  const tree = page.getByTestId('connection-tree');
  const button = (name: string) => tree.getByRole('button', { name, exact: true });
  await button('Laboratório').click();
  await button('Expandir Laboratório').click();
  const cases = [
    { group: 'Tabelas', name: 'CLIENTES', tabs: ['Colunas', 'Dados', 'Índices', 'Restrições', 'Triggers', 'Dependências', 'DDL', 'Mestre/detalhe'], inspect: 'DDL', content: 'CREATE TABLE' },
    { group: 'Views', name: 'V_CLIENTES', tabs: ['Colunas', 'Dados', 'Triggers', 'Dependências', 'DDL'], inspect: 'Triggers', content: 'Nenhum item nesta seção.' },
    { group: 'Procedures', name: 'P_CONSULTA', tabs: ['Parâmetros', 'Fonte', 'Dependências'], inspect: 'Fonte', content: 'COUNT' },
    { group: 'Funções', name: 'F_SOMA', tabs: ['Parâmetros', 'Fonte'], inspect: 'Fonte', content: 'RETURN' },
    { group: 'Triggers', name: 'TR_CLIENTE', tabs: ['Propriedades', 'Fonte'], inspect: 'Propriedades', content: 'BEFORE INSERT' },
    { group: 'Sequências', name: 'SEQ_CLIENTE', tabs: ['Propriedades'], inspect: 'Propriedades', content: 'Incremento' },
    { group: 'Domínios', name: 'D_NOME', tabs: ['Propriedades', 'Editar domínio'], inspect: 'Propriedades', content: 'VARCHAR' },
    { group: 'Exceções', name: 'E_CADASTRO', tabs: ['Propriedades'], inspect: 'Propriedades', content: 'Cadastro indisponível' },
    { group: 'Índices', name: 'IDX_CLIENTES_NOME', tabs: ['Propriedades', 'Colunas'], inspect: 'Colunas', content: 'NOME' },
    { group: 'Roles', name: 'CONSULTA', tabs: ['Propriedades', 'Membros'], inspect: 'Membros', content: 'PROBE_USER' },
  ];
  for (const item of cases) {
    await test.step(item.group, async () => {
      await button(item.group).click();
      await button(item.name).click();
      const tabs = page.getByRole('tablist', { name: 'Detalhes de ' + item.name });
      await expect(tabs.getByRole('tab')).toHaveText(item.tabs);
      if (item.group === 'Domínios') {
        await tabs.getByRole('tab', { name: 'Editar domínio', exact: true }).click();
        const shared = page.getByRole('region', {name:'Editar domínio', exact:true});
        await expect(shared).toContainText('CLIENTES.NOME');
      }
      await tabs.getByRole('tab', { name: item.inspect, exact: true }).click();
      await expect(page.getByRole('tabpanel', { name: item.inspect, exact: true })).toContainText(item.content);
    });
  }

  const open = page.getByRole('tablist', { name: 'Objetos abertos' });
  await open.getByRole('tab', { name: 'CLIENTES', exact: true }).click();
  const rootUrl = new URL('/', baseURL).href;
  await page.route(rootUrl, route => route.request().method() === 'POST'
    ? route.abort('connectionfailed') : route.continue(), { times: 1 });
  await page.getByRole('button', { name: 'Atualizar CLIENTES', exact: true }).click();
  const retry = page.getByRole('button', { name: 'Tentar novamente', exact: true });
  await expect(retry).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: 'O console não respondeu.' })).toBeVisible();
  await retry.click();
  const restored = page.getByRole('tablist', { name: 'Detalhes de CLIENTES' });
  await restored.getByRole('tab', { name: 'Dados', exact: true }).click();
  await expect(page.getByRole('table', { name: 'Dados de CLIENTES' })).toContainText('Pesquisa Açucena');
});
