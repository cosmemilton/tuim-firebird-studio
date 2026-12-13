'use server';

import type { ActionResult, LoginResult } from '@/lib/action-result';
import { signIn, signOut } from '@/server/service';
import { runAction, textArgument } from './_run';

export async function loginAction(
  identifier: string,
  password: string,
): Promise<ActionResult<LoginResult>> {
  return runAction('auth.login', async () => {
    const { challengeRequired } = await signIn(textArgument(identifier), textArgument(password));
    return { challengeRequired };
  });
}

export async function logoutAction(): Promise<ActionResult<null>> {
  return runAction('auth.logout', async () => {
    await signOut();
    return null;
  });
}
