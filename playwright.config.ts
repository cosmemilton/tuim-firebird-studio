import { defineConfig } from '@playwright/test';
import { randomBytes } from 'node:crypto';
const port = Number(process.env.E2E_PORT ?? '43217');
if (!Number.isInteger(port) || port < 1024 || port > 65529) throw new Error('São necessárias sete portas de teste consecutivas.');
const origin = 'http://localhost:' + port;
const catalog = { viewport: { width: 1672, height: 941 }, deviceScaleFactor: 1 };
const revocation = /@revoga-conexao/;
process.env.E2E_ADMIN_PASSWORD ??= randomBytes(30).toString('base64url');
process.env.E2E_WORKSPACE_PASSWORD ??= randomBytes(30).toString('base64url');
export default defineConfig({
  testDir: './e2e', workers: 1, retries: 0, timeout: 70_000,
  use: { baseURL: origin, browserName: 'chromium', screenshot: 'off', trace: 'off',
    launchOptions: { executablePath: process.env.E2E_CHROMIUM_EXECUTABLE || undefined } },
  projects: [
    { name: 'acesso', testIgnore: /(?:mfa|google|smtp|explorer|catalog|mutation|metadata-stream)\.spec\.ts/ },
    { name: 'mfa', testMatch: /mfa\.spec\.ts/, use: { baseURL: 'http://localhost:' + (port + 1) } },
    { name: 'google', testMatch: /google\.spec\.ts/, use: { baseURL: 'http://localhost:' + (port + 2) } },
    { name: 'smtp', testMatch: /smtp\.spec\.ts/, use: { baseURL: 'http://localhost:' + (port + 3) } },
    { name: 'explorador', testMatch: /explorer\.spec\.ts/, use: { baseURL: 'http://localhost:' + (port + 4) } },
    { name: 'catalogo', testMatch: /(?:catalog|mutation|metadata-stream)\.spec\.ts/, grepInvert: revocation,
      use: { ...catalog, baseURL: 'http://localhost:' + (port + 5) } },
    // Revoking access also removes the user's stored connection credentials.
    { name: 'catalogo-revogacao', testMatch: /catalog\.spec\.ts/, grep: revocation,
      use: { ...catalog, baseURL: 'http://localhost:' + (port + 6) } },
  ],
  globalSetup: './scripts/e2e-server.mjs',
});
