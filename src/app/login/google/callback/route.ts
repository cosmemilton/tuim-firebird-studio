import { randomUUID } from 'node:crypto';
import { NextResponse, type NextRequest } from 'next/server';
import { AppError } from '@/lib/action-result';
import { getContext } from '@/server/auth';
import { isElectronDesktop } from '@/server/electron-mode';
import { consumeGoogleFlow, exchangeGoogleCode, googleFlowCookie } from '@/server/google-oauth';
import { finishGoogleLink, finishGoogleLogin } from '@/server/google-session';
import { getGoogleProviderConfig, googleRedirectUri } from '@/server/google-settings';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function redirectTo(path: string, redirectUri: string, authHeaders?: Headers) {
  const response = NextResponse.redirect(new URL(path, redirectUri), 303);
  response.headers.set('Cache-Control', 'no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  for (const cookie of authHeaders?.getSetCookie() ?? []) response.headers.append('Set-Cookie', cookie);
  return response;
}

export async function GET(request: NextRequest) {
  if (isElectronDesktop()) return new Response(null, { status: 404 });
  const redirectUri = googleRedirectUri();
  let failurePage = '/login?google=error';
  try {
    const params = request.nextUrl.searchParams;
    const { db } = await getContext();
    const binding = request.cookies.get(googleFlowCookie(redirectUri).name)?.value;
    const states = params.getAll('state');
    const flow = consumeGoogleFlow(db, states.length === 1 ? states[0] : null, binding);
    if (flow.owner) failurePage = '/seguranca?google=error';
    const config = await getGoogleProviderConfig();
    const codes = params.getAll('code');
    const issuers = params.getAll('iss');
    if (!config || params.has('error') || codes.length !== 1 ||
        (issuers.length && (issuers.length !== 1 || issuers[0] !== 'https://accounts.google.com'))) {
      return redirectTo(failurePage, redirectUri);
    }
    const identity = await exchangeGoogleCode(codes[0], flow, config, redirectUri);
    if (flow.owner) {
      await finishGoogleLink(request.headers, flow.owner, identity, flow.revision);
      return redirectTo('/seguranca?google=linked', redirectUri);
    }
    const login = await finishGoogleLogin(request.headers, identity, flow.revision);
    return redirectTo(login.challengeRequired ? '/login/verificar' : '/', redirectUri, login.headers);
  } catch (cause) {
    if (!(cause instanceof AppError)) {
      console.error('[firebird-console] Falha no retorno do Google', { reference: randomUUID() });
    }
    return redirectTo(failurePage, redirectUri);
  }
}
