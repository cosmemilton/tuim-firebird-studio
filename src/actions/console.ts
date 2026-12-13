'use server';

import type { ActionResult, ConsoleState } from '@/lib/action-result';
import { getViewer, isInstalled, listInvitations } from '@/server/service';
import { isGoogleEnabled } from '@/server/google-settings';
import { isSmtpEnabled } from '@/server/smtp-settings';
import { isMailHistoryAvailable } from '@/server/mail-history';
import { isElectronDesktop } from '@/server/electron-mode';
import { runAction } from './_run';

export async function getConsoleStateAction(includeInvitations = false): Promise<ActionResult<ConsoleState>> {
  return runAction('console.state', async () => {
    const desktop = isElectronDesktop();
    const installed = await isInstalled();
    const identity = installed ? await getViewer() : null;
    const requiresMfaSetup = identity?.requiresMfaSetup ?? false;
    const hasPendingRecoveryCodes = identity?.hasPendingRecoveryCodes ?? false;
    const viewer = identity ? { id: identity.id, name: identity.name, role: identity.role } : null;
    const canManage = !desktop && viewer?.role === 'admin' && !requiresMfaSetup && !hasPendingRecoveryCodes;
    const canListInvitations = includeInvitations === true && canManage;
    const invitations = canListInvitations ? await listInvitations() : [];
    const googleEnabled = !desktop && installed && await isGoogleEnabled();
    const smtpEnabled = canListInvitations && await isSmtpEnabled();
    const mailHistoryAvailable = canManage && await isMailHistoryAvailable();
    return { installed, viewer, ...(desktop && { desktop }), mfaEnabled: identity?.mfaEnabled ?? false, requiresMfaSetup, hasPendingRecoveryCodes,
      invitations, googleEnabled, smtpEnabled, mailHistoryAvailable };
  });
}
