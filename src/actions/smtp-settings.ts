'use server';

import type { ActionResult } from '@/lib/action-result';
import type { SmtpSettings, SmtpSettingsInput } from '@/lib/smtp-settings';
import { sessionHeaders } from '@/server/service';
import { getSmtpSettings, saveSmtpSettings } from '@/server/smtp-settings';
import { runAction } from './_run';

export async function getSmtpSettingsAction(): Promise<ActionResult<SmtpSettings>> {
  return runAction('smtp.settings.read', async () => getSmtpSettings(await sessionHeaders()));
}

export async function saveSmtpSettingsAction(input: SmtpSettingsInput): Promise<ActionResult<SmtpSettings>> {
  return runAction('smtp.settings.save', async () => saveSmtpSettings(await sessionHeaders(), input));
}
