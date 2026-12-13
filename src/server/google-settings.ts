import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { GoogleSettings, GoogleSettingsInput } from '@/lib/google-settings';
import { checkSession } from './access';
import { getContext } from './auth';
import { confirmCurrentPassword } from './confirm-password';
import { currentSession } from './mfa';
import { decryptSetting, encryptSetting, settingsKey } from './settings-crypto';
import { transaction } from './storage';

const inputSchema = z.object({
  enabled: z.boolean(),
  clientId: z.string().trim().max(512).regex(/^[A-Za-z0-9._-]*$/),
  clientSecret: z.string().max(2048).regex(/^[\x21-\x7e]*$/),
  password: z.string().min(1).max(128),
});

export function googleRedirectUri(): string {
  return new URL('/login/google/callback', process.env.FIREBIRD_CONSOLE_URL || 'http://localhost:3000').href;
}

function readSettings(db: DatabaseSync) {
  const row = db.prepare('SELECT enabled, client_id, secret_ciphertext, revision FROM console_google_settings WHERE id=1').get();
  if (!row) throw new Error('Missing Google settings');
  return { enabled: row.enabled === 1, clientId: String(row.client_id), encryptedSecret: String(row.secret_ciphertext), revision: Number(row.revision) };
}

function settingsForUi(db: DatabaseSync): GoogleSettings {
  const { enabled, clientId, encryptedSecret } = readSettings(db);
  return { enabled, clientId, hasClientSecret: Boolean(encryptedSecret), redirectUri: googleRedirectUri() };
}

export async function isGoogleEnabled(): Promise<boolean> {
  const { db } = await getContext();
  return readSettings(db).enabled;
}

export function assertGoogleRevision(db: DatabaseSync, expected: number) {
  const settings = readSettings(db);
  if (!settings.enabled || settings.revision !== expected) {
    throw new AppError('FORBIDDEN', 'O acesso pelo Google mudou. Volte ao login e tente novamente.');
  }
}

export async function getGoogleProviderConfig() {
  const { auth, db } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'google-client-secret');
  const { enabled, clientId, encryptedSecret, revision } = readSettings(db);
  if (!enabled) return null;
  return { clientId, clientSecret: decryptSetting(encryptedSecret, clientId, key), revision };
}

function requireAdministrator(db: DatabaseSync, session: {userId: string; sessionId: string}) {
  if (checkSession(db, session.userId, session.sessionId).viewer.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Apenas o Administrator pode configurar o login pelo Google.');
  }
}

export async function getGoogleSettings(headers: Headers) {
  const session = await currentSession(headers);
  const { db } = await getContext();
  requireAdministrator(db, session);
  return settingsForUi(db);
}

export async function saveGoogleSettings(headers: Headers, rawInput: GoogleSettingsInput) {
  const session = await currentSession(headers);
  const { db, auth } = await getContext();
  requireAdministrator(db, session);
  const parsed = inputSchema.safeParse(rawInput);
  if (!parsed.success) throw new AppError('VALIDATION', 'Confira o Client ID, o Client Secret e a senha atual.');
  const { enabled, clientId, clientSecret, password } = parsed.data;
  await confirmCurrentPassword(headers, session.userId, password);
  const key = settingsKey((await auth.$context).secret, 'google-client-secret');
  return transaction(db, () => {
    requireAdministrator(db, session);
    const before = readSettings(db);
    if (clientId !== before.clientId && before.encryptedSecret && !clientSecret) {
      throw new AppError('VALIDATION', 'Informe o Client Secret correspondente ao novo Client ID.');
    }
    if ((clientSecret && !clientId) || (enabled && (!clientId || (!clientSecret && !before.encryptedSecret)))) {
      throw new AppError('VALIDATION', 'Informe o Client ID e o Client Secret da aplicação Google.');
    }
    const secret = clientSecret ? encryptSetting(clientSecret, clientId, key) : before.encryptedSecret;
    db.prepare('UPDATE console_google_settings SET enabled=?,client_id=?,secret_ciphertext=?,revision=revision+1 WHERE id=1')
      .run(enabled ? 1 : 0, clientId, secret);
    db.exec('DELETE FROM console_google_flow');
    return settingsForUi(db);
  });
}
