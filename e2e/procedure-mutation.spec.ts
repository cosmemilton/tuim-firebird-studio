import { expect, test, type Locator } from '@playwright/test';
import { captureCatalog as evidence } from './support/capture-catalog';
import { chooseUserAction } from './support/user-menu';
import { submitWorkspaceLogin } from './support/local-login';

const wait = { timeout: 25000 };

test('procedures avulsas no Explorador com revisão e confirmação do destino', async ({page}) => {
  test.skip(process.env.E2E_PROCEDURE !== '1' || !process.env.E2E_FB_SECOND_DB, 'Requer laboratório de procedures descartável.');
  test.setTimeout(185000);
  page.setDefaultTimeout(18000);
  const tree = page.getByTestId('connection-tree');
  const btn = (el: Locator, name: string) => el.getByRole('button',{name,exact:true});
  const tab = (el: Locator, name: string) => el.getByRole('tab',{name,exact:true});
  const dialog = (name: string) => page.getByRole('dialog',{name,exact:true});
  const object = page.getByTestId('object-workspace').filter({visible:true});
  const edit = dialog('Editar procedure');
  const review = dialog('Revisar procedure');
  const create = dialog('Criar procedure');
  const code = (el: Locator) => el.getByRole('textbox',{name:'Corpo PSQL',exact:true});
  async function inspect(el: Locator, label: string) {
    await expect(el).toBeVisible(wait);
    await expect.poll(() => el.evaluate(d => Math.max(document.documentElement.scrollWidth - innerWidth,
      d.getBoundingClientRect().right - innerWidth, -d.getBoundingClientRect().left,
      d.querySelector('.cm-dialog__body')!.scrollWidth - d.querySelector('.cm-dialog__body')!.clientWidth))).toBeLessThanOrEqual(1);
    await evidence(page,label,[]);
  }
  async function destination(name: string, caption: string) {
    const commit = btn(review,caption);
    await expect(commit).toBeDisabled();
    const typed = review.getByLabel('Digite ' + name + ' para confirmar',{exact:true});
    await typed.fill(name);
    await expect(commit).toBeDisabled();
    await typed.fill(name + '_OUTRA');
    await review.getByText('Confirmo o destino Laboratório',{exact:true}).click();
    await expect(review.getByRole('checkbox',{name:/Confirmo o destino Laboratório/})).toBeChecked();
    await expect(commit).toBeDisabled();
    await typed.fill(name);
    await commit.click();
    await expect(review).toHaveCount(0,wait);
  }
  await page.goto('/');
  await submitWorkspaceLogin(page);
  async function lab() {
    await btn(tree,'Laboratório').click();
    if (!await btn(tree,'Procedures').isVisible()) await btn(tree,'Expandir Laboratório').click();
    await expect(btn(tree,'Procedures')).toBeVisible(wait);
  }
  await lab();
  await page.getByRole('button',{name:'Criar procedure',exact:true}).click();
  await create.getByLabel('Nome da procedure',{exact:true}).fill('p_nova');
  await expect(create.getByRole('tab')).toHaveCount(4);
  for (const [name,input] of [['Parâmetros de entrada','VALOR'],['Parâmetros de saída','DOBRO']]) {
    await tab(create,name).click();
    const fields = create.getByRole('tabpanel',{name,exact:true});
    await btn(fields,'Adicionar parâmetro').click();
    await fields.getByLabel('Nome do parâmetro').fill(input);
    await expect(fields.getByRole('combobox',{name:'Tipo do parâmetro'})).toBeVisible();
    if (input === 'VALOR') await fields.getByLabel('Valor padrão').fill('0');
    await btn(fields,'Concluir').click();
    await btn(fields,'Editar parâmetro 1').click();
    await expect(fields.getByLabel('Nome do parâmetro')).toHaveValue(input);
    await btn(fields,'Adicionar parâmetro').click();
    await fields.getByLabel('Nome do parâmetro').fill('DESCARTAR');
    await btn(fields,'Remover parâmetro 2').click();
  }
  await tab(create,'Parâmetros de saída').press('ArrowRight');
  const local = create.getByRole('tabpanel',{name:'Variáveis locais'});
  await btn(local,'Adicionar variável').click();
  await local.getByLabel('Nome da variável').fill('NOVA');
  await btn(local,'Concluir').click();
  await btn(local,'Editar variável 1').click();
  await local.getByLabel('Nome da variável').fill('N');
  await btn(local,'Adicionar variável').click();
  await btn(local,'Remover variável 2').click();
  await tab(create,'Corpo PSQL').click();
  await code(create).fill('BEGIN\n  N = VALOR;\n  DOBRO = N * 2;\n  SUSPEND;\nEND');
  await inspect(create,'procedure-criar-claro');
  await btn(create,'Revisar definição').click();
  const ddl = review.getByLabel('SQL proposto');
  await expect(ddl).toContainText('CREATE PROCEDURE "P_NOVA"',wait);
  await expect(ddl).not.toContainText('SET TERM');
  await expect(ddl).toContainText('DECLARE VARIABLE N INTEGER;');
  const clipboard = await page.evaluateHandle(() => {
    const copies: string[] = [];
    Object.defineProperty(navigator, 'clipboard', { configurable:true, value:{
      writeText: async (value: string) => { copies.push(value); },
    }});
    return copies;
  });
  const definition = await ddl.textContent();
  await btn(review,'Copiar SQL').click();
  await btn(review,'Copiar para isql').click();
  await expect.poll(() => clipboard.jsonValue()).toEqual([definition,'SET TERM ^ ;\n' + definition + '\n^\nSET TERM ; ^\n']);
  await clipboard.dispose();
  await destination('P_NOVA','Confirmar criação');
  await expect(object.getByRole('heading',{name:'P_NOVA',exact:true})).toBeVisible(wait);
  await btn(object,'Editar procedure').click();
  await expect(code(edit)).toHaveValue(/DOBRO = N \* 2;/,wait);
  await tab(edit,'Parâmetros de entrada').click();
  await expect(edit.getByRole('tabpanel')).toContainText('= 0');
  await btn(edit,'Cancelar').click();

  await chooseUserAction(page,'Configurações');
  await page.getByRole('tab',{name:'Aparência'}).click();
  await page.getByRole('button',{name:'Usar tema escuro'}).click();
  const line = page.getByRole('button',{name:'Alternar para tema Linha'});
  if (await line.isVisible()) await line.click();
  await page.getByRole('link',{name:'Explorador de bancos'}).click();
  await lab();
  await btn(tree,'Procedures').click();
  await btn(tree,'P_EDITAR').click();
  await expect(btn(object,'Editar procedure')).toBeVisible(wait);
  await btn(object,'Editar procedure').press('F2');
  await expect(code(edit)).toHaveValue(/TOTAL = N \+ 1;/,wait);
  await expect(btn(edit,'Revisar definição')).toBeDisabled();
  const original = await code(edit).inputValue();
  await tab(edit,'Variáveis locais').click();
  const list = edit.getByRole('tabpanel',{name:'Variáveis locais'});
  const declarations = await btn(list,'Editar variável 1').getAttribute('title');
  expect(declarations).toBe('N INTEGER');
  await tab(edit,'Corpo PSQL').click();
  await code(edit).fill(original.replace('N + 1','N + 2'));
  await inspect(edit,'procedure-editar-escuro');
  await page.setViewportSize({width:390,height:844});
  await inspect(edit,'procedure-editar-escuro-celular');
  await btn(edit,'Revisar definição').click();
  await expect(review.getByLabel('SQL anterior')).toContainText('N + 1',wait);
  await expect(ddl).toContainText('ALTER PROCEDURE "P_EDITAR"');
  await expect(ddl).toContainText('N + 2');
  await expect(review).toContainText('P_USA_EDITAR');
  await inspect(review,'procedure-revisar-escuro-celular');
  await btn(review,'Voltar').click();
  await expect(code(edit)).toHaveValue(/N \+ 2/);
  await btn(edit,'Revisar definição').click();
  await expect(ddl).toContainText('N + 2',wait);
  await page.setViewportSize({width:1440,height:900});
  await inspect(review,'procedure-revisar-escuro');
  await destination('P_EDITAR','Aplicar alteração');
  await expect(object.getByRole('tabpanel',{name:'Fonte'})).toContainText('N + 2',wait);
  await btn(object,'Editar procedure').click();
  await tab(edit,'Variáveis locais').click();
  await expect(btn(list,'Editar variável 1')).toHaveAttribute('title',declarations!);
  await tab(edit,'Parâmetros de entrada').click();
  const inputs = edit.getByRole('tabpanel',{name:'Parâmetros de entrada'});
  await btn(inputs,'Editar parâmetro 1').click();
  await inputs.getByLabel('Valor padrão').fill('9');
  await expect(edit).toContainText('P_USA_EDITAR');
  await btn(edit,'Revisar definição').click();
  await expect(page.getByRole('alert').filter({hasText:/objetos que dependem/i})).toBeVisible(wait);
  await expect(review).toHaveCount(0);
  await btn(edit,'Cancelar').click();
  await btn(tree,'P_CURSOR').click();
  await btn(object,'Editar procedure').click();
  const unavailable = dialog('Edição indisponível');
  await expect(unavailable).toBeVisible(wait);
  await expect(btn(unavailable,'Revisar definição')).toHaveCount(0);
  await btn(unavailable,'Fechar editor').click();
});

test('listas da SP_ATUALIZA_MOVIMENTO em três abas com edição, inclusão e exclusão',async({page})=>{
  test.skip(process.env.E2E_PROCEDURE !== '1' || process.env.E2E_FB_SECOND_DB !== 'console_lab',
    'Requer laboratório descartável de procedures.');
  test.setTimeout(180000);
  page.setDefaultTimeout(18000);
  const name = 'SP_ATUALIZA_MOVIMENTO';
  const tree = page.getByTestId('connection-tree');
  const object = page.getByTestId('object-workspace').filter({visible:true});
  const btn=(el:Locator,label:string)=>el.getByRole('button',{name:label,exact:true});
  const edit = page.getByRole('dialog',{name:'Editar procedure',exact:true});
  const review = page.getByRole('dialog',{name:'Revisar procedure',exact:true});
  const inputs='Parâmetros de entrada', outputs='Parâmetros de saída', locals='Variáveis locais';
  const panel=(title:string)=>edit.getByRole('tabpanel',{name:title,exact:true});
  async function group(title:string) {
    await edit.getByRole('tab',{name:title,exact:true}).click();
    const pane=panel(title);
    await expect(pane).toBeVisible();
    return pane;
  }
  async function choose(pane:Locator,label:string,type:string) {
    await pane.getByRole('combobox',{name:label,exact:true}).click();
    await page.getByRole('option',{name:type,exact:true}).click();
  }
  async function inspect(file:string) {
    expect(await edit.evaluate(e=>Math.max(e.scrollWidth-e.clientWidth,document.documentElement.scrollWidth-innerWidth,
      ...Array.from(e.querySelectorAll('.proc-fields-list,.proc-field-details')).map(n=>n.scrollWidth-n.clientWidth)))).toBeLessThanOrEqual(1);
    await evidence(page,file,[]);
  }
  async function accept(signature:boolean) {
    await btn(edit,'Revisar definição').click();
    await expect(review.getByLabel('SQL anterior')).toContainText(name,wait);
    const ddl=review.getByLabel('SQL proposto');
    if(signature){
      await expect(review).toContainText('Mudança de assinatura');
      await expect(review).toContainText('chamadas externas');
    }
    return ddl;
  }
  async function commit(){
    await review.getByText('Confirmo o destino Laboratório',{exact:true}).click();
    await review.getByLabel('Digite '+name+' para confirmar').fill(name);
    await btn(review,'Aplicar alteração').click();
    await expect(review).toHaveCount(0,wait);
    await expect(object.getByRole('tabpanel',{name:'Fonte'})).toContainText('REGISTROS',wait);
    await btn(object,'Editar procedure').click();
    await expect(edit.getByRole('tab')).toHaveCount(4,wait);
  }

  await page.goto('/login');
  await submitWorkspaceLogin(page);
  await btn(tree,'Laboratório').click();
  if(!await btn(tree,'Procedures').isVisible()) await btn(tree,'Expandir Laboratório').click();
  await btn(tree,'Procedures').click();
  await btn(tree,name).click();
  await btn(object,'Editar procedure').click();
  const input=await group(inputs);
  await btn(input,'Editar parâmetro 1').press('Enter');
  await expect(input.getByLabel('Nome do parâmetro')).toHaveValue('P_DOCUMENTO');
  await expect(input.getByLabel('Tamanho')).toHaveValue('20');
  await expect(input.getByLabel('Charset')).toHaveValue('WIN1252');
  await inspect('lista-entrada-claro');
  await input.getByLabel('Tamanho').fill('30');
  await input.getByLabel('Valor padrão').fill("''");
  await btn(input,'Adicionar parâmetro').click();
  await input.getByLabel('Nome do parâmetro').fill('P_ROTULO');
  await choose(input,'Tipo do parâmetro','Domínio');
  const domain = input.getByLabel('Domínio');
  await expect(domain).toBeVisible();
  expect(await domain.evaluate(el=>Array.from((el as HTMLInputElement).list?.options ?? []).map(o=>o.value))).toContain('D_ROTULO');
  await domain.fill('D_ROTULO');
  await input.getByLabel('Valor padrão').fill("'teste'");
  await inspect('lista-dominio-claro');

  const output = await group(outputs);
  await btn(output,'Editar parâmetro 1').click();
  await choose(output,'Tipo do parâmetro','BIGINT');
  await expect(output.getByLabel('Valor padrão')).toHaveCount(0);
  await btn(output,'Adicionar parâmetro').click();
  await output.getByLabel('Nome do parâmetro').fill('SALDO');
  await choose(output,'Tipo do parâmetro','NUMERIC');
  await output.getByLabel('Precisão').fill('12');
  await output.getByLabel('Escala').fill('4');
  await inspect('lista-saida-claro');

  const local = await group(locals);
  await btn(local,'Editar variável 1').click();
  await choose(local,'Tipo da variável','BIGINT');
  await local.getByLabel('Valor padrão').fill('1');
  await btn(local,'Adicionar variável').click();
  await local.getByLabel('Nome da variável').fill('V_ORIGEM');
  await choose(local,'Tipo da variável','TYPE OF COLUMN');
  await local.getByLabel('Tabela').fill('TESTE_EDICAO');
  await local.getByLabel('Coluna').fill('NOME');
  await inspect('lista-variaveis-claro');
  await page.setViewportSize({width:390,height:844});
  await local.getByLabel('Coluna').scrollIntoViewIfNeeded();
  await inspect('lista-variaveis-celular');
  await page.setViewportSize({width:1440,height:900});
  const ddl=await accept(true);
  await expect(ddl).toContainText(/VARCHAR\(30\) CHARACTER SET "?WIN1252"? = ''/);
  await expect(ddl).toContainText('D_ROTULO');
  await expect(ddl).toContainText('NUMERIC(12, 4)');
  await expect(ddl).toContainText('DECLARE VARIABLE V_ORIGEM TYPE OF COLUMN TESTE_EDICAO.NOME;');
  await evidence(page,'lista-revisao-claro',[]);
  await commit();
  await page.evaluate(()=>{document.documentElement.dataset.theme='cm-dark';document.documentElement.dataset.layout='b';});
  for(const title of [inputs,outputs,locals]){
    const fields=await group(title);
    const item=title===locals?'variável':'parâmetro';
    const row=(n:number)=>btn(fields,'Editar '+item+' '+n);
    await expect(row(2)).toHaveAttribute('title',title===locals?/V_ORIGEM.*TYPE OF COLUMN/:title===outputs?/SALDO.*NUMERIC/:/P_ROTULO.*D_ROTULO/);
    await row(1).click();
    if(title===inputs){
      await expect(fields.getByLabel('Tamanho')).toHaveValue('30');
      await expect(fields.getByLabel('Charset')).toHaveValue('WIN1252');
      await expect(fields.getByLabel('Valor padrão')).toHaveValue("''");
    } else await expect(row(1)).toHaveAttribute('title',/BIGINT/);
    await inspect('lista-'+(title===locals?'variaveis':title===inputs?'entrada':'saida')+'-escuro');
    if(title===inputs) {
      await page.setViewportSize({width:390,height:844});
      await inspect('lista-entrada-escuro-celular');
      await page.setViewportSize({width:1440,height:900});
    }
    await btn(fields,'Remover '+item+' 2').click();
  }
  const reduced=await accept(true);
  await expect(reduced).not.toContainText(/V_ORIGEM|SALDO|P_ROTULO/);
  await commit();
  for(const title of [inputs,outputs,locals]){
    const fields=await group(title);
    await expect(fields.getByRole('button',{name:/^Editar /})).toHaveCount(1);
  }
  await btn(edit,'Cancelar').click();
});
