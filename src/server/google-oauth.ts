import { createHash, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { transaction } from './storage';

const authorizationEndpoint = 'https://accounts.google.com/o/oauth2/v2/auth';
const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const trustedIssuers = ['https://accounts.google.com', 'accounts.google.com'];
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), { timeoutDuration: 6_000 });
const flowLifetime = 600_000;
const randomToken = () => randomBytes(32).toString('base64url');
const digest = (value: string) => createHash('sha256').update(value).digest('base64url');
const isRandomToken = (value?: string | null): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const invalidFlow = () => new AppError('FORBIDDEN', 'O acesso com Google expirou ou não pôde ser validado. Inicie novamente.');
const emailSchema = z.email().max(254);

export type GoogleFlowOwner = { userId: string; sessionId: string };
export type GoogleProviderConfig = { clientId: string; clientSecret: string; revision: number };
export type GoogleIdentity = { subject: string; email: string; emailVerified: true; hostedDomain?: string };

export function googleFlowCookie(redirectUri: string) {
  const secure = process.env.NODE_ENV === 'production' || new URL(redirectUri).protocol === 'https:';
  return { name: (secure ? '__Host-' : '') + 'firebird-console-google-flow', httpOnly: true,
    secure, sameSite: 'lax' as const, path: '/', maxAge: flowLifetime / 1000 };
}

export function beginGoogleFlow(
  db: DatabaseSync, config: GoogleProviderConfig, redirectUri: string,
  previousBinding: string | undefined, owner: GoogleFlowOwner | null,
) {
  const binding = isRandomToken(previousBinding) ? previousBinding : randomToken();
  const state = randomToken();
  const nonce = randomToken();
  const verifier = randomToken();
  const now = Date.now();
  transaction(db, () => {
    db.prepare('DELETE FROM console_google_flow WHERE expires_at <= ?').run(now);
    const count = db.prepare('SELECT COUNT(*) AS n FROM console_google_flow').get();
    if (Number(count?.n) >= 4096) throw new AppError('RATE_LIMITED', 'Há muitos acessos em andamento. Tente novamente em alguns minutos.');
    db.prepare(`INSERT INTO console_google_flow
      (state_hash,binding_hash,nonce,verifier,user_id,session_id,revision,expires_at)
      VALUES (?,?,?,?,?,?,?,?)`).run(digest(state), digest(binding), nonce, verifier, owner?.userId ?? null,
      owner?.sessionId ?? null, config.revision, now + flowLifetime);
  });
  const target = new URL(authorizationEndpoint);
  target.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email',
    state, nonce, code_challenge_method: 'S256', code_challenge: digest(verifier), prompt: 'select_account',
  }).toString();
  return { url: target.href, binding };
}

export function consumeGoogleFlow(db: DatabaseSync, state: string | null, binding: string | undefined) {
  if (!isRandomToken(state) || !isRandomToken(binding)) throw invalidFlow();
  const row = db.prepare(`DELETE FROM console_google_flow
    WHERE state_hash=? AND binding_hash=? AND expires_at>?
    RETURNING nonce,verifier,user_id,session_id,revision`).get(digest(state), digest(binding), Date.now());
  if (!row) throw invalidFlow();
  if ((row.user_id === null) !== (row.session_id === null)) throw invalidFlow();
  const owner = row.user_id === null ? null : { userId: String(row.user_id), sessionId: String(row.session_id) };
  return { nonce: String(row.nonce), verifier: String(row.verifier), revision: Number(row.revision), owner };
}

export async function verifyGoogleIdToken(token: string, clientId: string, nonce: string, key: JWTVerifyGetKey = googleKeys): Promise<GoogleIdentity> {
  try {
    const { payload } = await jwtVerify(token, key, {
      algorithms: ['RS256'], issuer: trustedIssuers, audience: clientId,
      requiredClaims: ['exp', 'iat', 'sub', 'nonce', 'email', 'email_verified'],
      maxTokenAge: '10m', clockTolerance: 5,
    });
    const multipleAudiences = Array.isArray(payload.aud) && payload.aud.length > 1;
    if ((payload.azp !== undefined || multipleAudiences) && payload.azp !== clientId) throw invalidFlow();
    const email = emailSchema.safeParse(payload.email);
    if (payload.nonce !== nonce || payload.email_verified !== true || !email.success ||
        typeof payload.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(payload.sub)) throw invalidFlow();
    if (payload.hd !== undefined && (typeof payload.hd !== 'string' || !payload.hd || payload.hd.length > 253)) throw invalidFlow();
    return { subject: payload.sub, email: email.data, emailVerified: true,
      ...(typeof payload.hd === 'string' ? { hostedDomain: payload.hd } : {}) };
  } catch {
    throw invalidFlow();
  }
}

export async function exchangeGoogleCode(
  code: string, flow: ReturnType<typeof consumeGoogleFlow>, config: GoogleProviderConfig, redirectUri: string,
  request: typeof fetch = fetch, key: JWTVerifyGetKey = googleKeys,
) {
  if (!code || code.length > 4096 || flow.revision !== config.revision) throw invalidFlow();
  try {
    const response = await request(tokenEndpoint, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret,
        grant_type: 'authorization_code', code_verifier: flow.verifier, code, redirect_uri: redirectUri }),
    });
    if (!response.ok) throw invalidFlow();
    const result = await response.json();
    if (typeof result?.id_token !== 'string' || result.id_token.length > 32_768) throw invalidFlow();
    return await verifyGoogleIdToken(result.id_token, config.clientId, flow.nonce, key);
  } catch {
    throw invalidFlow();
  }
}
