import type { BrowserContext } from '@playwright/test';

type GoogleAccount = { sub: string; email: string; hd?: string; emailVerified?: boolean };

export async function chooseGoogleAccount(context: BrowserContext, identity: GoogleAccount) {
  const pattern = 'https://accounts.google.com/**';
  await context.unroute(pattern);
  await context.route(pattern, async route => {
    const request = new URL(route.request().url());
    const query = request.searchParams;
    const redirectUri = query.get('redirect_uri');
    if (!redirectUri || new URL(redirectUri).hostname !== 'localhost' ||
        query.get('code_challenge_method') !== 'S256' || !query.get('nonce') || !query.get('state')) {
      await route.abort();
      return;
    }
    const code = Buffer.from(JSON.stringify({
      identity, redirectUri, clientId:query.get('client_id'), challenge:query.get('code_challenge'), nonce:query.get('nonce'),
    })).toString('base64url');
    const callback = new URL(redirectUri);
    callback.searchParams.set('code', code);
    callback.searchParams.set('state', query.get('state')!);
    await route.fulfill({status:302, headers:{location: callback.href, 'cache-control':'no-store'}, body:''});
  });
}
