import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from 'jose';
import { beginGoogleFlow, consumeGoogleFlow, exchangeGoogleCode, googleFlowCookie, verifyGoogleIdToken } from '../src/server/google-oauth';
import { initConsoleTables } from '../src/server/storage';

const config = { clientId: 'test.apps.googleusercontent.com', clientSecret: randomUUID(), revision: 7 };
const redirectUri = 'https://console.example.test/login/google/callback';
const denied = { code: 'FORBIDDEN' };

test('o fluxo OIDC vincula navegador, estado e PKCE e consome o estado uma única vez', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  initConsoleTables(db);
  const owner = { userId: randomUUID(), sessionId: randomUUID() };
  const attempt = beginGoogleFlow(db, config, redirectUri, undefined, owner);
  const target = new URL(attempt.url);
  assert.equal(target.origin + target.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.equal(target.searchParams.get('redirect_uri'), redirectUri);
  assert.equal(target.searchParams.get('scope'), 'openid email');
  assert.equal(target.searchParams.get('response_type'), 'code');
  assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(target.searchParams.has('code_verifier'), false);
  assert.equal(target.searchParams.has('client_secret'), false);
  const cookie = googleFlowCookie(redirectUri);
  assert.ok(cookie.secure && cookie.httpOnly && cookie.sameSite === 'lax');

  const state = target.searchParams.get('state');
  const other = beginGoogleFlow(db, config, redirectUri, undefined, null);
  assert.throws(() => consumeGoogleFlow(db, state, other.binding), denied);
  const flow = consumeGoogleFlow(db, state, attempt.binding);
  assert.deepEqual(flow.owner, owner);
  assert.notEqual(flow.nonce, state);
  assert.equal(flow.nonce, target.searchParams.get('nonce'));
  assert.equal(createHash('sha256').update(flow.verifier).digest('base64url'), target.searchParams.get('code_challenge'));
  assert.throws(() => consumeGoogleFlow(db, state, attempt.binding), denied);
  db.prepare('UPDATE console_google_flow SET expires_at=0').run();
  assert.throws(() => consumeGoogleFlow(db, new URL(other.url).searchParams.get('state'), other.binding), denied);
});

test('a troca usa o endpoint fixo e entrega à aplicação apenas a identidade verificada', async () => {
  const nonce = randomUUID();
  const flow = { revision: config.revision, verifier: randomUUID(), nonce, owner: null };
  const keys = await generateKeyPair('RS256', { extractable: true });
  const jwks = createLocalJWKSet({ keys: [{ ...await exportJWK(keys.publicKey), kid: 'test' }] });
  const now = Math.floor(Date.now() / 1000);
  const claims: JWTPayload = {
    iss: 'https://accounts.google.com', aud: config.clientId, iat: now, exp: now + 300,
    nonce, sub: 'example-user', email: 'conta@example.test', email_verified: true, hd: 'example.test',
  };
  const sign = (payload: JWTPayload, privateKey = keys.privateKey) => new SignJWT(payload)
    .setProtectedHeader({ alg: 'RS256', kid: 'test' }).sign(privateKey);
  const idToken = await sign(claims);
  const code = randomUUID();
  const request: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://oauth2.googleapis.com/token');
    assert.equal(options?.method, 'POST');
    assert.equal(options?.redirect, 'error');
    assert.ok(options?.body instanceof URLSearchParams);
    assert.equal(options.body.get('grant_type'), 'authorization_code');
    assert.equal(options.body.get('code_verifier'), flow.verifier);
    assert.equal(options.body.get('redirect_uri'), redirectUri);
    assert.equal(options.body.get('code'), code);
    assert.equal(options.body.get('client_secret'), config.clientSecret);
    return Response.json({ id_token: idToken, access_token: 'unused', refresh_token: 'unused' });
  };
  assert.deepEqual(await exchangeGoogleCode(code, flow, config, redirectUri, request, jwks), {
    subject: 'example-user', email: 'conta@example.test', emailVerified: true, hostedDomain: 'example.test',
  });
  let requested = false;
  await assert.rejects(exchangeGoogleCode(code, { ...flow, revision: 6 }, config, redirectUri,
    async () => { requested = true; return Response.json({}); }, jwks), denied);
  assert.equal(requested, false);

  for (const change of [
    { iss: 'https://issuer.example.test' }, { aud: 'outro-cliente' }, { exp: now - 60 }, { iat: now + 60 },
    { nonce: 'outro-nonce' }, { sub: '' }, { email_verified: false }, { email: 'invalido' },
    { aud: [config.clientId, 'other'] }, { azp: 'other' },
  ]) {
    const invalid = await sign({ ...claims, ...change });
    await assert.rejects(verifyGoogleIdToken(invalid, config.clientId, nonce, jwks), denied);
  }
  const otherKey = await generateKeyPair('RS256');
  const otherToken = await sign(claims, otherKey.privateKey);
  await assert.rejects(verifyGoogleIdToken(otherToken, config.clientId, nonce, jwks), denied);
});
