import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';

export function settingsKey(installationSecret: string, purpose: 'google-client-secret' | 'smtp-password' | 'firebird-password' | 'saved-query') {
  return Buffer.from(hkdfSync('sha256', installationSecret, '', 'firebird-console/' + purpose + '/v1', 32));
}

export function encryptSetting(value: string, binding: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(binding));
  const payload = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), payload.toString('base64url')].join('.');
}

export function decryptSetting(envelope: string, binding: string, key: Buffer): string {
  const match = /^v1\.([\w-]{16})\.([\w-]{22})\.([\w-]+)$/.exec(envelope);
  if (!match) throw new Error('Invalid encrypted setting');
  const [, iv, tag, payload] = match;
  const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  cipher.setAAD(Buffer.from(binding));
  cipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([cipher.update(Buffer.from(payload, 'base64url')), cipher.final()]).toString('utf8');
}
