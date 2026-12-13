'use server';

import type { ActionResult } from '@/lib/action-result';
import type { GoogleSettings, GoogleSettingsInput } from '@/lib/google-settings';
import { getGoogleSettings, saveGoogleSettings } from '@/server/google-settings';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function getGoogleSettingsAction(): Promise<ActionResult<GoogleSettings>> {
  return runAction('google.settings.read', async () => getGoogleSettings(await sessionHeaders()));
}

export async function saveGoogleSettingsAction(input: GoogleSettingsInput): Promise<ActionResult<GoogleSettings>> {
  return runAction('google.settings.save', async () => saveGoogleSettings(await sessionHeaders(), input));
}
