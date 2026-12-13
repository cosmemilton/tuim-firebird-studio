import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

// Loaded only by the disposable Playwright server. Production always uses Google's HTTPS endpoints.
export async function useGoogleTestTransport() {
  const keyPair = await generateKeyPair('RS256');
  const kid = 'test-google-key';
  const jwk = { ...await exportJWK(keyPair.publicKey), kid, alg: 'RS256', use: 'sig' };
  const usedCodes = new Set();
  const originalFetch = globalThis.fetch.bind(globalThis);
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.href === 'https://www.googleapis.com/oauth2/v3/certs') {
      return Response.json({keys: [jwk]}, {headers: {'cache-control':'public,max-age=600'}});
    }
    if (url.href === 'https://oauth2.googleapis.com/token') {
      const request = new Request(input, init);
      const form = new URLSearchParams(await request.text());
      const code = form.get('code');
      if (!code || usedCodes.has(code)) return Response.json({error:'invalid_grant'}, {status:400});
      const record = JSON.parse(Buffer.from(code, 'base64url').toString('utf8'));
      const challenge = createHash('sha256').update(form.get('code_verifier') || '').digest('base64url');
      if (challenge !== record.challenge || form.get('redirect_uri') !== record.redirectUri ||
          form.get('client_id') !== record.clientId || !form.get('client_secret')) {
        return Response.json({error:'invalid_grant'}, {status:400});
      }
      usedCodes.add(code);
      const { sub, email, emailVerified = true, hd } = record.identity;
      const token = await new SignJWT({nonce:record.nonce, email, email_verified:emailVerified, ...(hd ? {hd}: {})})
        .setProtectedHeader({alg:'RS256', kid}).setSubject(sub).setIssuedAt().setExpirationTime('5m')
        .setIssuer('https://accounts.google.com').setAudience(record.clientId).sign(keyPair.privateKey);
      return Response.json({id_token:token, access_token:'test-only', token_type:'Bearer', expires_in:300});
    }
    if (url.hostname.endsWith('.google.com') || url.hostname.endsWith('.googleapis.com')) {
      throw new Error('Chamada ao Google fora do transporte do teste.');
    }
    return originalFetch(input, init);
  };
}
