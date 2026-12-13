import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { productName } from '@/lib/product';
import { getContext } from './auth';
import { finishMailLog, startMailLog } from './mail-history';
import { deliverConsoleMail } from './mail-transport';
import { ADMIN_EMAIL } from './membership';
import { isSmtpEnabled } from './smtp-settings';
import { transaction } from './storage';

const emailSchema = z.string().trim().max(254).toLowerCase().pipe(z.email());
const invalid = () => new AppError('VALIDATION', 'Este link é inválido ou expirou. Solicite outro e-mail de recuperação.');
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const ttl = 20 * 60_000;

function trustedOrigin() {
  try {
    const url = new URL(process.env.FIREBIRD_CONSOLE_URL ?? 'http://localhost:3000');
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (!url.username && !url.password && (url.protocol === 'https:' || (url.protocol === 'http:' && local))) return url.origin;
  } catch { /* refuse invalid origins without exposing configuration */ }
  return null;
}

export async function recoveryAvailable() {
  return Boolean(trustedOrigin()) && await isSmtpEnabled();
}

function eligible(db: DatabaseSync, email: string) {
  if (email === ADMIN_EMAIL || email.endsWith('.invalid')) return undefined;
  const rows = db.prepare(`SELECT u.id,m.role,u.emailVerified AS verified
    FROM "user" u LEFT JOIN console_member m ON m.user_id=u.id WHERE u.email=? COLLATE NOCASE LIMIT 2`).all(email);
  const item = rows[0];
  if (rows.length !== 1 || item.role !== 'support' || item.verified !== 1) return undefined;
  if (db.prepare(`SELECT id FROM "account" WHERE userId=? AND providerId='credential'
      AND password IS NOT NULL AND password<>'' LIMIT 2`).all(item.id).length !== 1) return undefined;
  return String(item.id);
}

function reserveRecovery(db: DatabaseSync, bucket: string, now: number) {
  return transaction(db, () => {
    db.prepare('DELETE FROM console_mail_limit WHERE until_ms<=?').run(now);
    db.prepare('DELETE FROM console_password_reset WHERE expires_at<=?').run(now);
    const limits = [['reset-site', 40, 60 * 60_000], [bucket, 3, 20 * 60_000]] as const;
    const query = db.prepare('SELECT attempts FROM console_mail_limit WHERE bucket=?');
    if (limits.some(([key, limit]) => Number(query.get(key)?.attempts ?? 0) >= limit)) return false;
    const add = db.prepare(`INSERT INTO console_mail_limit(bucket,attempts,until_ms) VALUES (?,1,?)
      ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1`);
    for (const [key, _, period] of limits) add.run(key, now + period);
    return true;
  });
}

/** Same pre-response work and acknowledgement regardless of whether a mailbox exists. */
export async function queuePasswordRecovery(address: unknown) {
  const parsed = emailSchema.safeParse(address);
  if (!parsed.success) throw new AppError('VALIDATION', 'Informe um endereço de e-mail válido.');
  const origin = trustedOrigin();
  if (!origin || !await isSmtpEnabled()) return null;
  const { db, auth } = await getContext();
  const { secret } = await auth.$context;
  const email = parsed.data;
  const bucket = 'reset-email:' + createHmac('sha256', secret).update(email).digest('hex');
  if (!reserveRecovery(db, bucket, Date.now())) return null;

  return async () => {
    if (!await isSmtpEnabled()) return;
    const reserved = transaction(db, () => {
      const id = eligible(db, email);
      if (!id) return null;
      const now = Date.now();
      const previous = db.prepare('SELECT expires_at FROM console_password_reset WHERE user_id=?').get(id);
      if (previous && Number(previous.expires_at) - ttl + 90_000 > now) return null;
      const token = randomBytes(32).toString('base64url');
      const hash = hashToken(token);
      const log = startMailLog(db, 'reset', email);
      db.prepare(`INSERT INTO console_password_reset(hash,user_id,email,expires_at) VALUES (?,?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET hash=excluded.hash,email=excluded.email,expires_at=excluded.expires_at`)
        .run(hash, id, email, now + ttl);
      return { token, hash, log };
    });
    if (!reserved) return;
    const url = new URL('/login/redefinir', origin);
    url.hash = reserved.token;
    const outcome = await deliverConsoleMail({ email, subject: `Recuperação de senha do ${productName}`,
      text: 'Se você solicitou uma nova senha, abra o link abaixo em até 20 minutos. Ele só pode ser usado uma vez.\n\n'
        + url.href + '\n\nCaso não tenha solicitado, ignore esta mensagem.' });
    transaction(db, () => {
      if (outcome.status === 'failed') db.prepare('DELETE FROM console_password_reset WHERE hash=?').run(reserved.hash);
      finishMailLog(db, reserved.log, outcome);
    });
  };
}

export async function replaceRecoveredPassword(token: unknown, password: unknown) {
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !await recoveryAvailable()) throw invalid();
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !password.trim()) {
    throw new AppError('VALIDATION', 'Use uma senha de 12 a 128 caracteres.');
  }
  const { db, auth } = await getContext();
  const hash = hashToken(token);
  const pending = () => {
    const reset = db.prepare('SELECT user_id,email FROM console_password_reset WHERE hash=? AND expires_at>?').get(hash, Date.now());
    if (!reset || eligible(db, String(reset.email)) !== reset.user_id) throw invalid();
    return { id: String(reset.user_id), email: String(reset.email) };
  };
  pending();
  const passwordHash = await (await auth.$context).password.hash(password);
  const { email, log } = transaction(db, () => {
    if (!db.prepare('SELECT 1 FROM console_smtp_settings WHERE id=1 AND enabled=1').get()) throw invalid();
    const { id, email } = pending();
    if (db.prepare('DELETE FROM console_password_reset WHERE hash=?').run(hash).changes !== 1) throw invalid();
    const now = new Date().toISOString();
    const changed = db.prepare(`UPDATE "account" SET password=?,updatedAt=?
      WHERE userId=? AND providerId='credential' AND password IS NOT NULL`).run(passwordHash, now, id);
    if (changed.changes !== 1) throw invalid();
    db.prepare('DELETE FROM "session" WHERE userId=?').run(id);
    return { email, log: startMailLog(db, 'password_changed', email) };
  });
  return async () => {
    const outcome = await deliverConsoleMail({ email, subject: `Senha alterada no ${productName}`,
      text: 'A senha da sua conta foi redefinida e as sessões anteriores foram encerradas. Se você não fez esta alteração, avise o administrador.' });
    finishMailLog(db, log, outcome);
  };
}
