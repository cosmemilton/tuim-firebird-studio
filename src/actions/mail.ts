'use server';

import { after } from 'next/server';
import { sessionHeaders } from '@/server/service';
import { readMailHistory } from '@/server/mail-history';
import { retryFailedMail } from '@/server/invitation-mail';
import { queuePasswordRecovery, recoveryAvailable, replaceRecoveredPassword } from '@/server/password-recovery';
import { runAction, textArgument } from './_run';

export async function passwordRecoveryAvailableAction() {
  return runAction('auth.password.request', recoveryAvailable);
}

export async function requestPasswordRecoveryAction(email: string) {
  return runAction('auth.password.request', async () => {
    const work = await queuePasswordRecovery(email);
    if (work) after(async () => { try { await work(); } catch { console.error('[firebird-console] Falha na recuperação por e-mail'); } });
    return null;
  });
}

export async function replaceRecoveredPasswordAction(token: string, password: string) {
  return runAction('auth.password.replace', async () => {
    const work = await replaceRecoveredPassword(token, password);
    after(async () => { try { await work(); } catch { console.error('[firebird-console] Falha no aviso de alteração de senha'); } });
    return null;
  });
}

export async function mailHistoryAction(page: number) {
  return runAction('mail.history.read', async () => readMailHistory(await sessionHeaders(), page));
}

export async function retryMailAction(id: string) {
  return runAction('mail.history.retry', async () => retryFailedMail(await sessionHeaders(), textArgument(id)));
}
