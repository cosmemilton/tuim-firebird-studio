import { expect, test, type Page } from '@playwright/test';
import { chooseUserAction, expectCurrentUserLink, openUserMenu, type UserDestination } from './support/user-menu';
import { login } from './support/local-login';

async function measureWorkspace(page: Page) {
  return page.getByRole('main').evaluate(main => {
    const heading = main.querySelector('h1');
    const header = document.querySelector('header.workspace-header');
    const inner = header?.querySelector('.header-inner');
    const intro = main.querySelector<HTMLElement>('.page-header');
    const emblem = intro?.querySelector<HTMLElement>('.page-header-icon');
    const panel = main.querySelector<HTMLElement>('.invitations-history, [role="tabpanel"]:not([hidden])');
    if (!heading || !header || !inner || !intro || !emblem || !panel) throw new Error('Estrutura do layout autenticado ausente.');
    const head = header.getBoundingClientRect();
    const bar = inner.getBoundingClientRect();
    const body = main.getBoundingClientRect();
    const title = heading.getBoundingClientRect();
    return {
      headerTop: head.top,
      headerBottom: head.bottom,
      headerLeft: bar.left,
      headerRight: bar.right,
      mainLeft: body.left,
      mainRight: body.right,
      titleLeft: title.left,
      titleTop: title.top,
      titleBottom: title.bottom,
      introTop: intro.getBoundingClientRect().top,
      introBottom: intro.getBoundingClientRect().bottom,
      iconTop: emblem.getBoundingClientRect().top,
      iconWidth: emblem.offsetWidth,
      expectedTitleLeft: emblem.getBoundingClientRect().right + parseFloat(getComputedStyle(intro).columnGap),
      panelLeft: panel.getBoundingClientRect().left,
      panelRight: panel.getBoundingClientRect().right,
      panelPadding: getComputedStyle(panel).padding,
      titleSize: getComputedStyle(heading).fontSize,
      overflow: document.documentElement.scrollWidth - window.innerWidth,
    };
  });
}

async function checkTabDimensions(page: Page) {
  const tabs = page.getByRole('tablist').getByRole('tab');
  const activePanel = page.getByRole('tabpanel');
  const labels = await tabs.allTextContents();
  const heights: number[] = [];
  const naturalHeights: number[] = [];
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await tabs.first().focus();

  for (const [index, label] of labels.entries()) {
    if (index > 0) await page.keyboard.press('ArrowRight');
    await expect(tabs.nth(index)).toBeFocused();
    await expect(tabs.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(activePanel).toHaveCount(1);
    await expect(activePanel).toHaveAccessibleName(label.trim());
    const size = await activePanel.evaluate(panel => {
      const main = panel.closest('main');
      const content = panel.querySelector('section,form');
      if (!main || !content) throw new Error('Conteúdo da aba ausente.');
      const bounds = panel.getBoundingClientRect();
      const style = getComputedStyle(panel);
      const left = bounds.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
      const right = bounds.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
      const rect = content.getBoundingClientRect();
      const edges = [[Math.abs(rect.left - left), Math.abs(rect.right - right)]];
      const forms = Array.from(panel.querySelectorAll('form'), form => form.getBoundingClientRect());
      if (forms.length) {
        // No Explorador os dois formulários juntos ocupam a largura útil.
        edges.push([Math.abs(Math.min(...forms.map(form => form.left)) - left),
          Math.abs(Math.max(...forms.map(form => form.right)) - right)]);
      }
      const naturalHeight = content.getBoundingClientRect().bottom - bounds.top
        + parseFloat(style.paddingBottom) + parseFloat(style.borderBottomWidth);
      // Inactive forms must not receive keyboard or programmatic focus while reserving space.
      const otherButtons = Array.from(main.querySelectorAll<HTMLButtonElement>('[role="tabpanel"] button'));
      const inactiveFocused = otherButtons.some(button => {
        if (panel.contains(button)) return false;
        button.focus({ preventScroll: true });
        return document.activeElement === button;
      });
      return {
        height: bounds.height, naturalHeight, edges, inactiveFocused,
        widthDifference: Math.abs(bounds.width - main.getBoundingClientRect().width),
      };
    });
    expect(size.inactiveFocused, label).toBe(false);
    expect(size.widthDifference, label).toBeLessThanOrEqual(1);
    for (const [left, right] of size.edges) {
      expect(Math.max(left, right), label).toBeLessThanOrEqual(1);
    }
    heights.push(size.height);
    naturalHeights.push(size.naturalHeight);
  }
  for (const height of heights) expect(Math.abs(height - Math.max(...naturalHeights))).toBeLessThanOrEqual(1);
  await page.keyboard.press('Home');
  await expect(tabs.first()).toBeFocused();
  await expect(tabs.first()).toHaveAttribute('aria-selected', 'true');
}

for (const viewport of [{ name: 'desktop', width: 1280, height: 720 }, { name: 'celular', width: 390, height: 844 }]) {
  test(`cabeçalho, margens e navegação por teclado em ${viewport.name}`, async ({ page }) => {
    const password = process.env.E2E_ADMIN_PASSWORD;
    if (!password) throw new Error('Senha de teste do Administrator ausente.');
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await login(page, 'Administrator', password);
    await chooseUserAction(page, 'Convites de acesso');
    await expect(page.getByRole('heading', { level: 1, name: 'Convites de acesso' })).toBeVisible();
    const header = page.getByRole('banner');
    const original = await header.elementHandle();
    if (!original) throw new Error('Cabeçalho do console ausente.');
    await expect(page.getByRole('navigation', { name: 'Menu principal' })).toBeVisible();
    const initial = await measureWorkspace(page);

    async function checkPage(title: UserDestination) {
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
      await expectCurrentUserLink(page, title);
      expect(await header.evaluate((current, first) => current === first, original)).toBe(true);
      const view = await measureWorkspace(page);
      expect(view.headerTop).toBe(0);
      expect(Math.abs(view.headerBottom - initial.headerBottom)).toBeLessThanOrEqual(1);
      expect(Math.abs(view.mainLeft - initial.mainLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(view.mainRight - initial.mainRight)).toBeLessThanOrEqual(1);
      expect(Math.abs(view.mainLeft - view.headerLeft)).toBeLessThanOrEqual(1);
      expect(Math.abs(view.mainRight - view.headerRight)).toBeLessThanOrEqual(1);
      expect(Math.abs(view.titleLeft - view.expectedTitleLeft)).toBeLessThanOrEqual(1);
      expect(view.iconWidth).toBeGreaterThan(0);
      expect(view.titleSize).toBe(initial.titleSize);
      expect(view.titleLeft).toBe(initial.titleLeft);
      expect(view.introTop).toBe(initial.introTop);
      expect(view.panelLeft).toBe(view.mainLeft);
      expect(view.panelRight).toBe(view.mainRight);
      expect(view.panelPadding).toBe(initial.panelPadding);
      if (viewport.width >= 768) {
        expect(view.iconTop).toBe(initial.iconTop);
        expect(view.introBottom).toBe(initial.introBottom);
      }
      expect(view.introTop).toBeGreaterThanOrEqual(view.headerBottom);
      expect(view.titleTop).toBeGreaterThanOrEqual(view.introTop);
      expect(view.titleBottom).toBeLessThanOrEqual(view.introBottom);
      expect(view.overflow).toBeLessThanOrEqual(0);
    }

    await checkPage('Convites de acesso');
    const add = page.getByRole('button', { name: 'Novo convite', exact: true });
    const hint = page.getByRole('tooltip').filter({ hasText: 'Novo convite' });
    await add.hover();
    await expect(hint).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(hint).toHaveCount(0);
    await add.focus();
    await expect(hint).toBeVisible();
    await add.press('Escape');
    await expect(hint).toHaveCount(0);
    await add.press('Enter');
    const form = page.getByRole('dialog', { name: 'Novo convite' });
    await expect(form.getByLabel('E-mail da pessoa')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(form).toHaveCount(0);
    await expect(add).toBeFocused();

    await chooseUserAction(page, 'Segurança da conta');
    await checkPage('Segurança da conta');
    expect(await page.getByRole('tablist', { name: 'Segurança da conta' }).getByRole('tab').count()).toBeGreaterThan(1);
    await checkTabDimensions(page);
    await page.setViewportSize({ width: viewport.width === 390 ? 1280 : 390, height: viewport.height });
    await checkTabDimensions(page);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });

    await chooseUserAction(page, 'Configurações');
    await checkPage('Configurações');
    await expect(page.getByRole('tab', { name: 'Envio de e-mail' })).toHaveAttribute('aria-selected', 'true');
    await checkTabDimensions(page);
    await page.setViewportSize({ width: viewport.width, height: 350 });
    const title = page.getByRole('heading', { level: 1, name: 'Configurações' });
    const before = await title.evaluate(heading => heading.getBoundingClientRect().top);
    await page.mouse.move(viewport.width / 2, 280);
    await page.mouse.wheel(0, 500);
    await expect.poll(() => title.evaluate(heading => heading.getBoundingClientRect().top)).toBeLessThan(before - 40);
    expect(await header.evaluate(element => element.getBoundingClientRect().top)).toBe(0);
    await openUserMenu(page);
    const invitations = page.getByRole('link', { name: 'Convites de acesso' });
    await expect(invitations).toBeInViewport();
    await invitations.click();
    await expect(page.getByRole('heading', { level: 1, name: 'Convites de acesso' })).toBeVisible();
    expect(await header.evaluate((current, node) => current === node, original)).toBe(true);
    await original.dispose();
  });
}
