'use server';

import type { ActionResult } from '@/lib/action-result';
import { initializeDesktop } from '@/server/desktop-setup';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function initializeDesktopAction(password: string, confirmation: string): Promise<ActionResult<void>> {
  return runAction('desktop.initialize', async () => initializeDesktop(await sessionHeaders(), password, confirmation));
}
