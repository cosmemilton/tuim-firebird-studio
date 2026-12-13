'use server';

import { cookies } from 'next/headers';
import { AppError, type ActionResult } from '@/lib/action-result';
import { getContext } from '@/server/auth';
import { beginGoogleFlow, googleFlowCookie } from '@/server/google-oauth';
import { authorizeGoogleLink, getGoogleLinkedAccount } from '@/server/google-session';
import { getGoogleProviderConfig, googleRedirectUri } from '@/server/google-settings';
import { sessionHeaders } from '@/server/service';
import { runAction, textArgument } from './_run';

async function start(password?: string) {
  const config = await getGoogleProviderConfig();
  if (!config) throw new AppError('CONFLICT', 'O acesso com Google está desativado neste console.');
  const { db, auth } = await getContext();
  const headers = await sessionHeaders();
  const owner = password === undefined ? null : await authorizeGoogleLink(headers, password);
  if (!owner && await auth.api.getSession({ headers })) {
    throw new AppError('CONFLICT', 'Saia da sua conta antes de iniciar outro acesso.');
  }
  const redirectUri = googleRedirectUri();
  const cookie = googleFlowCookie(redirectUri);
  const store = await cookies();
  const flow = beginGoogleFlow(db, config, redirectUri, store.get(cookie.name)?.value, owner);
  store.set({ ...cookie, value: flow.binding });
  return { url: flow.url };
}

export async function startGoogleLoginAction(): Promise<ActionResult<{ url: string }>> {
  return runAction('google.login', () => start());
}

export async function startGoogleLinkAction(password: string): Promise<ActionResult<{ url: string }>> {
  return runAction('google.link', () => start(textArgument(password)));
}

export async function getGoogleLinkStatusAction(): Promise<ActionResult<{ email: string } | null>> {
  return runAction('google.link.status', async () => getGoogleLinkedAccount(await sessionHeaders()));
}
