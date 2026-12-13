import type { Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export async function captureCatalog(page: Page, name: string, regions: string[]) {
  const output = process.env.E2E_CATALOG_EVIDENCE;
  if (!output) return;
  mkdirSync(output, { recursive:true });
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document.getAnimations().filter(animation => {
      const end = animation.effect?.getComputedTiming().endTime;
      return typeof end === 'number' && Number.isFinite(end);
    });
    await Promise.allSettled(finite.map(animation => animation.finished));
  });
  const boxes: Record<string, unknown> = {};
  for (const id of regions) {
    const element = page.getByTestId(id).filter({visible:true}).first();
    if (await element.count()) boxes[id] = await element.boundingBox();
  }
  for (const [id, locator] of [
    ['registro',page.getByTestId('connection-tree').getByRole('button',{name:'Registrar banco',exact:true})],
    ['busca',page.getByTestId('connection-tree').locator('.catalog-filter')],
    ['abas',page.getByRole('tablist',{name:'Objetos abertos'})],
    ['menu',page.locator('.explorer-context-popup').filter({has:page.getByRole('menu',{name:'Ações de Comercial'})})]
  ] as const) {
    if (await locator.count() && await locator.first().isVisible()) boxes[id] = await locator.first().boundingBox();
  }
  writeFileSync(path.join(output, name + '.json'),JSON.stringify(boxes));
  await page.screenshot({path:path.join(output,name+'.png'), animations:'disabled',style:'.cm-toast__viewport { visibility:hidden; }'});
}
