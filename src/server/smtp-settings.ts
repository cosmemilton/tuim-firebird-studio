import { isIP } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { SmtpSecurity, SmtpSettings, SmtpSettingsInput } from '@/lib/smtp-settings';
import { checkSession } from './access';
import { getContext } from './auth';
import { confirmCurrentPassword } from './confirm-password';
import { currentSession } from './mfa';
import { decryptSetting, encryptSetting, settingsKey } from './settings-crypto';
import { transaction } from './storage';

const singleLine = (max: number) => z.string().max(max).regex(/^[^\x00-\x1f\x7f]*$/);
const inputSchema = z.object({
  enabled: z.boolean(), host: singleLine(255).transform(v => v.trim().toLowerCase()),
  port: z.number().int().min(1).max(65535), security: z.enum(['starttls', 'tls', 'plain']),
  senderName: singleLine(150).trim(), senderEmail: singleLine(254).trim(),
  username: singleLine(320).trim(), smtpPassword: singleLine(2048), password: z.string().min(1).max(128),
});

function normalizeHost(value: string) {
  if (!value || isIP(value)) return value;
  if (value.startsWith('[') && value.endsWith(']') && isIP(value.slice(1, -1)) === 6) return value.slice(1, -1);
  const host = value.replace(/\.$/, '');
  if (host.length > 253 || !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new AppError('VALIDATION', 'Informe o nome ou IP do servidor SMTP.');
  }
  return host;
}

function readSettings(db: DatabaseSync) {
  const row = db.prepare(`SELECT enabled,host,port,security,sender_name,sender_email,username,password_ciphertext
                          FROM console_smtp_settings WHERE id=1`).get();
  if (!row) throw new Error('Missing SMTP settings');
  const settings: SmtpSettings = {
    enabled: row.enabled === 1, host: String(row.host), port: Number(row.port), security: row.security as SmtpSecurity,
    senderName: String(row.sender_name), senderEmail: String(row.sender_email), username: String(row.username),
    hasPassword: Boolean(row.password_ciphertext),
  };
  return { settings, encryptedPassword: String(row.password_ciphertext) };
}

/** The password belongs to this destination and account, even if a database field is manually altered. */
function binding(settings: Pick<SmtpSettings, 'host' | 'port' | 'security' | 'username'>) {
  return JSON.stringify([settings.host, settings.port, settings.security, settings.username]);
}

function requireAdministrator(db: DatabaseSync, session: { userId: string; sessionId: string }) {
  if (checkSession(db, session.userId, session.sessionId).viewer.role !== 'admin') {
    throw new AppError('FORBIDDEN', 'Apenas o Administrator pode configurar o envio de e-mail.');
  }
}

export async function isSmtpEnabled(): Promise<boolean> {
  const { db } = await getContext();
  return readSettings(db).settings.enabled;
}

export async function getSmtpSettings(headers: Headers) {
  const session = await currentSession(headers);
  const { db } = await getContext();
  requireAdministrator(db, session);
  return readSettings(db).settings;
}

export async function getSmtpTransportConfig() {
  const { db, auth } = await getContext();
  const key = settingsKey((await auth.$context).secret, 'smtp-password');
  const { settings, encryptedPassword } = readSettings(db);
  if (!settings.enabled) return null;
  const { host, port, security, username, senderName, senderEmail } = settings;
  const smtpPassword = encryptedPassword ? decryptSetting(encryptedPassword, binding(settings), key) : '';
  return { host, port, security, username, smtpPassword, senderName, senderEmail };
}

export async function saveSmtpSettings(headers: Headers, rawInput: SmtpSettingsInput) {
  const session = await currentSession(headers);
  const { db, auth } = await getContext();
  requireAdministrator(db, session);
  const parsed = inputSchema.safeParse(rawInput);
  if (!parsed.success) throw new AppError('VALIDATION', 'Confira os campos do SMTP, a porta e a senha atual.');
  const input = { ...parsed.data, host: normalizeHost(parsed.data.host) };
  const { enabled, host, port, security, username, smtpPassword, senderName, senderEmail } = input;
  if (enabled && (!host || !senderEmail)) throw new AppError('VALIDATION', 'Informe o servidor SMTP e o e-mail do remetente para ativar o envio.');
  if (senderEmail && !z.email().safeParse(senderEmail).success) throw new AppError('VALIDATION', 'Informe um e-mail de remetente válido.');
  if (security === 'plain' && (username || smtpPassword)) throw new AppError('VALIDATION', 'O relay sem TLS exige conexão sem usuário e sem senha.');
  if (smtpPassword && (!username || !host)) throw new AppError('VALIDATION', 'Informe o servidor e o usuário correspondentes à senha SMTP.');
  await confirmCurrentPassword(headers, session.userId, input.password);
  const key = settingsKey((await auth.$context).secret, 'smtp-password');
  return transaction(db, () => {
    requireAdministrator(db, session);
    const before = readSettings(db);
    let ciphertext = '';
    if (username) {
      if (smtpPassword) ciphertext = encryptSetting(smtpPassword, binding(input), key);
      else if (binding(input) === binding(before.settings) && before.encryptedPassword) ciphertext = before.encryptedPassword;
      else throw new AppError('VALIDATION', 'Informe a senha SMTP correspondente ao servidor, porta, modo de segurança e usuário selecionados.');
    }
    db.prepare(`UPDATE console_smtp_settings SET enabled=?,host=?,port=?,security=?,sender_name=?,sender_email=?,
                username=?,password_ciphertext=? WHERE id=1`)
      .run(enabled ? 1 : 0, host, port, security, senderName, senderEmail, username, ciphertext);
    return readSettings(db).settings;
  });
}
