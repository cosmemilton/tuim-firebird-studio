'use server';

import { AppError, type ActionResult, type MfaMethod, type MfaState } from '@/lib/action-result';
import {
  acknowledgeRecoveryCodes, beginMfaSetup, cancelMfaSetup, confirmMfaSetup, disableMfa, getMfaState, getPendingRecoveryCodes,
  setMfaPolicy, verifyMfa,
} from '@/server/service';
import { runAction, textArgument } from './_run';

export async function getMfaStateAction(): Promise<ActionResult<MfaState>> {
  return runAction('mfa.state', async () => {
    const { required, enabled } = await getMfaState();
    return { required, enabled };
  });
}

export async function beginMfaSetupAction(password: string): Promise<ActionResult<{ totpURI: string; enrollmentId: string; expiresAt: number }>> {
  return runAction('mfa.begin', async () => {
    const { totpURI, enrollmentId, expiresAt } = await beginMfaSetup(textArgument(password));
    return { totpURI, enrollmentId, expiresAt };
  });
}

export async function confirmMfaSetupAction(code: string, enrollmentId: string): Promise<ActionResult<{ recoveryCodes: string[] }>> {
  return runAction('mfa.confirm', async () => {
    const { recoveryCodes } = await confirmMfaSetup(textArgument(code), textArgument(enrollmentId));
    return { recoveryCodes };
  });
}

export async function cancelMfaSetupAction(enrollmentId: string): Promise<ActionResult<null>> {
  return runAction('mfa.cancel', async () => {
    await cancelMfaSetup(textArgument(enrollmentId));
    return null;
  });
}

export async function disableMfaAction(password: string): Promise<ActionResult<null>> {
  return runAction('mfa.disable', async () => {
    await disableMfa(textArgument(password));
    return null;
  });
}

export async function getPendingRecoveryCodesAction(): Promise<ActionResult<{ recoveryCodes: string[] | null }>> {
  return runAction('mfa.recovery.read', async () => ({ recoveryCodes: await getPendingRecoveryCodes() }));
}

export async function acknowledgeRecoveryCodesAction(): Promise<ActionResult<null>> {
  return runAction('mfa.recovery.acknowledge', async () => {
    await acknowledgeRecoveryCodes();
    return null;
  });
}

export async function verifyMfaAction(code: string, method: MfaMethod): Promise<ActionResult<null>> {
  return runAction('mfa.verify', async () => {
    if (method !== 'totp' && method !== 'recovery') {
      throw new AppError('VALIDATION', 'Escolha um método de verificação disponível.');
    }
    await verifyMfa(textArgument(code), method);
    return null;
  });
}

export async function setMfaPolicyAction(required: boolean, password: string): Promise<ActionResult<null>> {
  return runAction('mfa.policy', async () => {
    if (typeof required !== 'boolean') {
      throw new AppError('VALIDATION', 'Escolha se o MFA é obrigatório para a equipe.');
    }
    await setMfaPolicy(required, textArgument(password));
    return null;
  });
}
