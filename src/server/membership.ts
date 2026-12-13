import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { ADMIN_EMAIL, checkSession } from './access';
import { isElectronDesktop, requireWebConsole } from './electron-mode';
import {
  historyToken, invitationTokenHash, invitationUrl, newInvitationToken, pendingInvitationForToken, registerInvitationAlias,
} from './invitation-link';
import { getContext } from './auth';
import { transaction } from './storage';

export type Viewer = { id: string; name: string; role: 'admin' | 'support' };
export type Invitation = { id: string; email: string; status: 'pending' | 'used' | 'expired' | 'revoked'; expiresAt: string; lastSentAt: string | null };
export { ADMIN_EMAIL };
const DAY = 86_400_000;
const inviteEmailSchema = z.email().max(254);
const invalidInvite = () => new AppError('INVALID_INVITE', 'Este convite é inválido, expirou ou já foi utilizado. Solicite outro convite ao administrador.');

function validPassword(password: string) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || !password.trim()) {
    throw new AppError('VALIDATION', 'Use uma senha de 12 a 128 caracteres.');
  }
}

function normalizeEmail(email: string) {
  if (typeof email !== 'string') throw new AppError('VALIDATION', 'Informe um e-mail válido.');
  const value = email.trim().toLowerCase();
  if (!inviteEmailSchema.safeParse(value).success || value === ADMIN_EMAIL) {
    throw new AppError('VALIDATION', 'Informe um e-mail válido para a pessoa convidada.');
  }
  return value;
}

/** Core Better Auth credential schema. Membership and account become visible in the same SQLite commit. */
function insertIdentity(db: DatabaseSync, email: string, name: string, passwordHash: string, role: Viewer['role'], emailVerified = false) {
  const id = randomUUID();
  const now = new Date().toISOString();
  db.prepare('INSERT INTO "user" (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?,?,?,?,?,?)')
    .run(id, name, email, emailVerified ? 1 : 0, now, now);
  db.prepare('INSERT INTO "account" (id,userId,accountId,providerId,password,createdAt,updatedAt) VALUES (?,?,?,\'credential\',?,?,?)')
    .run(randomUUID(), id, id, passwordHash, now, now);
  db.prepare('INSERT INTO console_member(user_id, role) VALUES (?,?)').run(id, role);
}

export async function isInstalled() {
  const { db } = await getContext();
  return !!db.prepare("SELECT 1 FROM console_member WHERE role='admin'").get();
}

export async function bootstrapAdministrator(password: string): Promise<void> {
  validPassword(password);
  const { db, auth } = await getContext();
  const check = () => {
    if (db.prepare("SELECT 1 FROM console_member WHERE role='admin'").get()
      || (isElectronDesktop() && db.prepare('SELECT 1 FROM "user" LIMIT 1').get())) {
      throw new AppError('CONFLICT', 'A instalação já possui um administrador. A senha existente foi preservada.');
    }
  };
  check();
  const hash = await (await auth.$context).password.hash(password);
  transaction(db, () => { check(); insertIdentity(db, ADMIN_EMAIL, 'Administrator', hash, 'admin'); });
}

export function memberFor(db: DatabaseSync, id: string): Viewer | null {
  const row = db.prepare('SELECT u.id,u.name,u.email,m.role FROM console_member m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=?').get(id);
  if (!row || (row.role !== 'admin' && row.role !== 'support')) return null;
  if (isElectronDesktop() && (row.role !== 'admin' || row.email !== ADMIN_EMAIL)) return null;
  return { id: String(row.id), name: String(row.name), role: row.role };
}

/** Only trusted callers with a session-derived actor ID can invoke administration. */
export function authorizeInvitations(db: DatabaseSync, actor: string, sessionId: string) {
  requireWebConsole();
  const access = checkSession(db, actor, sessionId);
  if (access.viewer.role !== 'admin') throw new AppError('FORBIDDEN', 'Apenas o administrador pode gerenciar convites.');
}

export async function issueInvitation(actor: string, address: string, sessionId: string) {
  const { db } = await getContext();
  const email = normalizeEmail(address);
  return transaction(db, () => {
    authorizeInvitations(db, actor, sessionId);
    if (db.prepare('SELECT 1 FROM "user" WHERE email=?').get(email)) throw new AppError('CONFLICT', 'Já existe uma conta para este e-mail.');
    const now = Date.now();
    if (db.prepare('SELECT 1 FROM console_invitation WHERE email=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?').get(email, now)) {
      throw new AppError('CONFLICT', 'Já existe um convite pendente para este e-mail. Revogue-o antes de gerar outro.');
    }
    const token = newInvitationToken();
    const id = randomUUID();
    const url = invitationUrl(token);
    db.prepare('INSERT INTO console_invitation (id,email,token_hash,expires_at,created_at,issued_by) VALUES (?,?,?,?,?,?)')
      .run(id, email, invitationTokenHash(token), now + DAY, now, actor);
    return { id, token, url };
  });
}

export async function listFor(actor: string, sessionId: string): Promise<Invitation[]> {
  const { db } = await getContext();
  authorizeInvitations(db, actor, sessionId);
  return db.prepare(`SELECT i.id,i.email,i.expires_at,i.used_at,i.revoked_at,d.sent_at FROM console_invitation i
    LEFT JOIN console_invitation_delivery d ON d.invitation_id=i.id ORDER BY i.created_at DESC,i.id`).all().map(row => ({
    id: String(row.id), email: String(row.email), expiresAt: new Date(Number(row.expires_at)).toISOString(),
    lastSentAt: row.sent_at === null ? null : new Date(Number(row.sent_at)).toISOString(),
    status: row.used_at !== null ? 'used' : row.revoked_at !== null ? 'revoked' : Number(row.expires_at) <= Date.now() ? 'expired' : 'pending',
  }));
}

export async function linkForInvitation(actor: string, id: string, sessionId: string) {
  const { auth, db } = await getContext();
  const { secret } = await auth.$context;
  return transaction(db, () => {
    authorizeInvitations(db, actor, sessionId);
    if (!db.prepare(`SELECT 1 FROM console_invitation
      WHERE id=? AND used_at IS NULL AND revoked_at IS NULL AND expires_at>?`).get(id, Date.now())) {
      throw new AppError('CONFLICT', 'O convite já não está pendente.');
    }
    const token = historyToken(id, secret);
    registerInvitationAlias(db, id, token);
    return { id, token, url: invitationUrl(token) };
  });
}

export async function revokeFor(actor: string, id: string, sessionId: string): Promise<void> {
  const { db } = await getContext();
  transaction(db, () => {
    authorizeInvitations(db, actor, sessionId);
    const now = Date.now();
    const changed = db.prepare('UPDATE console_invitation SET revoked_at=? WHERE id=? AND revoked_at IS NULL AND used_at IS NULL AND expires_at>?').run(now, id, now).changes;
    if (Number(changed) !== 1) throw new AppError('CONFLICT', 'O convite já não está pendente.');
  });
}

export async function acceptInvitation(token: string, displayName: string, password: string): Promise<void> {
  requireWebConsole();
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw invalidInvite();
  const name = typeof displayName === 'string' ? displayName.trim() : '';
  if (name.length < 2 || name.length > 100 || /[\u0000-\u001F\u007F]/.test(name)) throw new AppError('VALIDATION', 'Informe um nome de 2 a 100 caracteres.');
  validPassword(password);
  const { db, auth } = await getContext();
  const pending = () => pendingInvitationForToken(db, token);
  if (!pending()) throw invalidInvite();
  const hash = await (await auth.$context).password.hash(password);
  transaction(db, () => {
    const invitation = pending();
    if (!invitation || db.prepare('SELECT 1 FROM "user" WHERE email=?').get(invitation.email)) throw invalidInvite();
    const verified = !!db.prepare('SELECT 1 FROM console_invitation_email_proof WHERE token_hash=?').get(invitationTokenHash(token));
    insertIdentity(db, String(invitation.email), name, hash, 'support', verified);
    db.prepare('UPDATE console_invitation SET used_at=? WHERE id=?').run(Date.now(), invitation.id);
  });
}
