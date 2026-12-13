import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { passwordConfirmation } from './support/password-confirmation';
import { randomUUID } from 'node:crypto';
import { authenticatorCode } from './totp';
import { expect, test, type Page } from '@playwright/test';
import { chooseUserAction, openUserMenu } from './support/user-menu';
import { login } from './support/local-login';

test.use({ actionTimeout: 12_000, navigationTimeout: 20_000 });


const personal = (page:Page) => page.getByRole('switch', { name:'MFA da minha conta' });
const policy = (page:Page) => page.getByRole('switch', { name:'Exigir MFA dos usuários' });
const policyTab = (page:Page) => page.getByRole('tab', { name:'Política de MFA' });
const dialog = (page:Page) => page.getByRole('dialog');
const setupDialog = (page: Page) => page.getByRole('dialog', { name: 'Configurar autenticador', exact: true });
const setupConfirm = (page: Page) => setupDialog(page).getByRole('button', { name: 'Confirmar', exact: true });
const legacy = process.env.E2E_MFA_LEGACY === '1';

async function capture(page:Page, name:string, qr = false) {
  const dir = process.env.E2E_SECURITY_EVIDENCE;
  if (!dir) return;
  await expect(page.getByRole('list',{name:'Códigos de recuperação'})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({
    path:join(dir,name+'.png'), animations:'disabled',
    mask:[page.locator('input[name="password"]:visible'),...qr ? [
      page.locator('.authenticator-qr'),page.locator('.manual-key input'),page.locator('input[name="code"]'),
    ] : []], maskColor:'#476968',
  });
}

async function startSetup(page:Page, password:string) {
  await personal(page).click();
  await passwordConfirmation(page,'account').confirm(password);
  await expect(setupConfirm(page)).toBeVisible();
  await expect(page.getByLabel('Senha atual',{exact:true})).toHaveCount(0);
  await expect(dialog(page).getByLabel('Código do autenticador',{exact:true})).toBeFocused();
  return page.getByLabel('Chave de configuração',{exact:true}).inputValue();
}

async function checkSetupFooter(page: Page, size: 'desktop' | 'mobile') {
  const mobile = size === 'mobile';
  const viewport = mobile ? { width: 390, height: 844 } : { width: 1380, height: 840 };
  await page.setViewportSize(viewport);
  const footer = setupDialog(page).locator('.cm-dialog__footer');
  const buttons = ['Voltar', 'Cancelar', 'Confirmar'].map(name => footer.getByRole('button', { name, exact: true }));
  const dir = process.env.E2E_MFA_FOOTER_EVIDENCE;
  // Finish each check in the palette used by the existing masked screenshots.
  for (const theme of mobile ? ['cm-green', 'cm-dark'] : ['cm-dark', 'cm-green']) {
    await page.evaluate(async ({ theme, layout }) => {
      Object.assign(document.documentElement.dataset, { theme, layout });
      await document.fonts.ready;
    }, { theme, layout: mobile ? 'b' : 'a' });
    await buttons[0].focus();
    for (const target of buttons.slice(1)) {
      await page.keyboard.press('Tab');
      await expect(target).toBeFocused();
    }
    for (const target of [buttons[1], buttons[0]]) {
      await page.keyboard.press('Shift+Tab');
      await expect(target).toBeFocused();
    }
    await expect(footer).toBeInViewport({ ratio: 0.99 });
    const bounds = await footer.evaluate(element => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return {
        left: box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
        right: box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
      };
    });
    const [back, cancel, confirm] = await Promise.all(buttons.map(button => button.evaluate(element => {
      const { left, right, top, height } = element.getBoundingClientRect();
      return { left, right, centerY: top + height / 2 };
    })));
    const metrics = {
      viewport, theme, bounds, back, cancel, confirm,
      leftOffset: back.left - bounds.left, rightOffset: bounds.right - confirm.right,
      groupGap: cancel.left - back.right, actionGap: confirm.left - cancel.right,
      verticalSpread: Math.max(back.centerY, cancel.centerY, confirm.centerY) - Math.min(back.centerY, cancel.centerY, confirm.centerY),
    };
    if (dir) {
      await expect(footer.locator('input, .authenticator-qr, .manual-key')).toHaveCount(0);
      const path = join(dir, `mfa-rodape-${size}-${theme}`);
      await footer.screenshot({ path: path + '.png', animations: 'disabled' });
      await writeFile(path + '.json', JSON.stringify(metrics, null, 2));
    }
    expect(Math.abs(metrics.leftOffset)).toBeLessThanOrEqual(1);
    expect(Math.abs(metrics.rightOffset)).toBeLessThanOrEqual(1);
    expect(metrics.verticalSpread).toBeLessThanOrEqual(1);
    expect(metrics.actionGap).toBeGreaterThan(0);
    expect(metrics.groupGap).toBeGreaterThan(metrics.actionGap);
  }
}

async function cancellations(page: Page, password:string) {
  const box=dialog(page);
  const field=box.getByLabel('Senha atual',{exact:true});
  const proof=passwordConfirmation(page,'account');
  await expect(policyTab(page)).toHaveCount(0);
  await expect(page.getByLabel('Senha atual',{exact:true})).toHaveCount(0);
  await expect(personal(page)).toHaveAttribute('aria-checked','false');
  await capture(page,legacy?'legado':'antes-de-ativar');
  await personal(page).press('Space');
  await expect(field).toBeFocused();
  await capture(page,'confirmar-mfa');
  await page.keyboard.press('Tab');
  await expect(box.getByRole('button',{name:'Mostrar senha'})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  await field.fill(randomUUID());
  await page.keyboard.press('Escape');
  await expect(box).toHaveCount(0);
  await expect(personal(page)).toBeFocused();
  await personal(page).click();
  await proof.rejectInvalid();
  await expect(personal(page)).toHaveAttribute('aria-checked','false');
  await box.getByRole('button',{name:'Fechar',exact:true}).click();
  await expect(page.getByText('A senha atual está incorreta.',{exact:true})).toHaveCount(0);
  await personal(page).click();
  await proof.cancel();
  await expect(personal(page)).toHaveAttribute('aria-checked','false');
  let previous = '';
  for(const action of ['Voltar','Cancelar','Fechar','Escape']){
    const key = await startSetup(page,password);
    expect(Boolean(key) && key !== previous).toBe(true);
    previous=key;
    if(action==='Voltar'){
      await expect(box.locator('.authenticator-qr')).toBeVisible();
      await checkSetupFooter(page,'desktop');
      await capture(page,'ativacao-oculta',true);
    }
    if(action==='Cancelar'){
      await checkSetupFooter(page,'mobile');
      await capture(page,'ativacao-escuro-celular-oculta',true);
    }
    if(action==='Escape') await page.keyboard.press('Escape');
    else await box.getByRole('button',{name:action,exact:true}).click();
    await expect(box).toHaveCount(0);
    await expect(personal(page)).toBeFocused();
    await expect(personal(page)).toHaveAttribute('aria-checked','false');
    await expect(policyTab(page)).toHaveCount(0);
  }
  await page.setViewportSize({width:1380,height:840});
}

async function changePolicy(page:Page,password:string,required:boolean){
  const proof=passwordConfirmation(page,'administrator');
  await policyTab(page).click();
  await expect(policy(page)).toHaveAttribute('aria-checked',String(!required));
  await policy(page).click();
  await proof.cancel();
  await expect(policy(page)).toHaveAttribute('aria-checked',String(!required));
  await policy(page).click();
  await proof.rejectInvalid();
  await expect(policy(page)).toHaveAttribute('aria-checked',String(!required));
  await proof.confirm(password);
  await expect(policy(page)).toHaveAttribute('aria-checked',String(required));
  await expect(page.getByText('A senha atual está incorreta.',{exact:true})).toHaveCount(0);
  await expect(dialog(page)).toHaveCount(0);
  if(required) {
    await capture(page,'politica-obrigatoria');
    await page.getByRole('tab',{name:'Autenticador'}).click();
    await expect(personal(page)).toBeDisabled();
    await expect(page.getByText(/primeiro desligue a exigência/)).toBeVisible();
  }
}

async function enroll(page: Page, password: string) {
  const key = await startSetup(page,password);
  const field = page.getByLabel('Código do autenticador', { exact: true });
  await field.fill(authenticatorCode(key));
  await setupConfirm(page).click();
  const codes = page.getByRole('list', { name: 'Códigos de recuperação' }).getByRole('listitem');
  const menu = page.getByRole('navigation', { name: 'Menu principal' });
  const signOut = page.getByRole('button', { name: 'Sair', exact: true });
  async function checkRecoveryLock() {
    await expect(codes.first()).toBeVisible();
    await expect(menu).toHaveCount(0);
    await openUserMenu(page);
    await expect(page.getByRole('banner').getByRole('link')).toHaveCount(0);
    await expect(signOut).toBeDisabled();
    await page.keyboard.press('Escape');
  }
  await checkRecoveryLock();
  await page.reload();
  await checkRecoveryLock();
  const recoveryCode = (await codes.first().innerText()).trim();
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 12_000 }),
    page.getByRole('link', { name: 'Baixar códigos' }).click(),
  ]);
  expect(download.suggestedFilename()).toBe('tuim-firebird-studio-recuperacao.txt');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  const recoveryFile = Buffer.concat(chunks).toString('utf8').split('\n');
  expect(recoveryFile[0]).toBe('Tuim Firebird Studio — códigos de recuperação');
  expect(recoveryFile.includes(recoveryCode)).toBe(true);
  await page.getByRole('button', { name: 'Já guardei os códigos' }).click();
  await expect(codes).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('tabpanel', { name: 'Autenticador' }).getByText('MFA ativo', { exact: true })).toBeVisible();
  await expect(codes).toHaveCount(0);
  await expect(menu).toBeVisible();
  await openUserMenu(page);
  await expect(signOut).toBeEnabled();
  await page.keyboard.press('Escape');
  return { key, recoveryCode };
}

test('MFA voluntário, regra do Administrator, sessões abertas e recuperação de uso único', async ({
  browser, page, baseURL,
}) => {
  test.skip(legacy,'Usa uma instalação com política opcional.');
  test.setTimeout(200_000);
  const password = process.env.E2E_ADMIN_PASSWORD!;
  const supportEmail = `mfa-${randomUUID()}@example.test`;
  const supportPassword = `Suporte-${randomUUID()}`;
  const supportContext = await browser.newContext({ baseURL });
  const previousContext = await browser.newContext({ baseURL });
  try {
    await login(page, 'Administrator', password);
    const stale = await previousContext.newPage();
    await stale.clock.install();
    await login(stale, 'Administrator', password);
    await expect(stale.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    await chooseUserAction(stale, 'Segurança da conta');
    await startSetup(stale, password);
    await stale.clock.fastForward(301_000);
    await expect(dialog(stale)).toHaveCount(0);
    await expect(stale.getByText(/O tempo de configuração acabou/)).toBeVisible();
    await expect(personal(stale)).toHaveAttribute('aria-checked', 'false');

    await chooseUserAction(page, 'Convites de acesso');
    await page.getByRole('button', { name: 'Novo convite', exact: true }).click();
    await page.getByLabel('E-mail da pessoa').fill(supportEmail);
    await page.getByRole('button', { name: 'Gerar convite' }).click();
    const invitation = await page.getByRole('textbox', { name: 'Link do convite', exact: true }).inputValue();
    const support = await supportContext.newPage();
    await support.goto(invitation);
    await support.getByLabel('Nome', { exact: true }).fill('Suporte MFA');
    await support.getByLabel('Crie sua senha').fill(supportPassword);
    await support.getByRole('button', { name: 'Ativar conta' }).click();
    await expect(support.getByRole('heading', { name: 'Entrar no Tuim' })).toBeVisible();
    await login(support, supportEmail, supportPassword);
    await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();

    await chooseUserAction(page, 'Segurança da conta');
    await cancellations(page,password);
    const admin = await enroll(page, password);
    await stale.goto('/');
    await expect(stale).toHaveURL(/\/login(?:\/verificar)?$/);
    await page.goto('/seguranca');
    await changePolicy(page,password,true);

    await support.goto('/');
    await expect(support).toHaveURL(/\/seguranca$/);
    await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toHaveCount(0);
    await expect(support.getByRole('navigation', { name: 'Menu principal' })).toHaveCount(0);
    await expect(support.getByRole('tab', { name: 'Autenticador' })).toHaveAttribute('aria-selected', 'true');
    await expect(support.getByRole('tab', { name: 'Política de MFA' })).toHaveCount(0);
    await expect(support.getByRole('button', { name: 'Tornar MFA opcional' })).toHaveCount(0);
    const enrolledSupport = await enroll(support, supportPassword);
    await support.goto('/');
    await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();

    await page.goto('/seguranca');
    await changePolicy(page,password,false);
    await chooseUserAction(page, 'Sair');
    await login(page, 'Administrator', password);
    await expect(page).toHaveURL(/\/login\/verificar$/);
    await page.getByRole('link', { name: 'Usar código de recuperação' }).click();
    await page.getByLabel('Código de recuperação', { exact: true }).fill(admin.recoveryCode);
    await page.getByRole('button', { name: 'Verificar e entrar' }).click();
    await expect(page.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();

    await chooseUserAction(page, 'Sair');
    await login(page, 'Administrator', password);
    await page.getByRole('link', { name: 'Usar código de recuperação' }).click();
    await page.getByLabel('Código de recuperação', { exact: true }).fill(admin.recoveryCode);
    await page.getByRole('button', { name: 'Verificar e entrar' }).click();
    await expect(page.getByText('Confira o código informado e tente novamente.', { exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/login\/verificar\?metodo=recuperacao$/);

    await chooseUserAction(support, 'Sair');
    await login(support, supportEmail, supportPassword);
    await expect(support.getByRole('heading', { name: 'Verificar identidade' })).toBeVisible();
    await support.getByLabel('Código do autenticador').fill(authenticatorCode(enrolledSupport.key, 1));
    await support.getByRole('button', { name: 'Verificar e entrar' }).click();
    await expect(support.getByRole('heading', { name: 'Explorador de bancos', exact: true })).toBeVisible();
    await chooseUserAction(support,'Segurança da conta');
    const proof=passwordConfirmation(support,'account');
    await personal(support).click();
    await proof.cancel();
    await expect(personal(support)).toHaveAttribute('aria-checked','true');
    await personal(support).click();
    await proof.rejectInvalid();
    await expect(personal(support)).toHaveAttribute('aria-checked','true');
    await proof.confirm(supportPassword);
    await expect(personal(support)).toHaveAttribute('aria-checked','false');
    await support.reload();
    await expect(personal(support)).toHaveAttribute('aria-checked','false');
    await chooseUserAction(support,'Sair');
    await login(support,supportEmail,supportPassword);
    await expect(support.getByRole('heading',{name:'Explorador de bancos'})).toBeVisible();
  } finally {
    await Promise.all([supportContext.close(), previousContext.close()]);
  }
});

test('Administrator com política legada recupera o console pela matrícula, sem acesso antecipado',async({page})=>{
  test.skip(!legacy,'Requer instalação legada isolada.');
  test.setTimeout(160000);
  const password=process.env.E2E_ADMIN_PASSWORD!;
  await login(page,'Administrator',password);
  await expect(page).toHaveURL(/\/seguranca$/);
  const locked=async()=>{
    await expect(page.getByText(/Conclua a ativação do Administrator/)).toBeVisible();
    await expect(page.getByRole('navigation',{name:'Menu principal'})).toHaveCount(0);
    await expect(policyTab(page)).toHaveCount(0);
    await expect(dialog(page)).toHaveCount(0);
    await expect(personal(page)).toHaveAttribute('aria-checked','false');
    await openUserMenu(page);
    await expect(page.getByRole('banner').getByRole('link')).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Sair',exact:true})).toBeEnabled();
    await page.keyboard.press('Escape');
  };
  await page.reload();
  await locked();
  await capture(page,'legado');
  await startSetup(page,password);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await page.reload();
  await locked();
  for (const path of ['/','/configuracoes','/convites']) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/seguranca$/);
    await expect(personal(page)).toHaveAttribute('aria-checked','false');
  }
  await enroll(page,password);
  await expect(personal(page)).toBeDisabled();
  await changePolicy(page,password,false);
  await page.getByRole('tab',{name:'Autenticador'}).click();
  await expect(personal(page)).toBeEnabled();
  await expect(personal(page)).toHaveAttribute('aria-checked','true');
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Explorador de bancos'})).toBeVisible();
});
