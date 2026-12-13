import type { DatabaseSync } from 'node:sqlite';
import { serializeSignedCookie } from 'better-call';
import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import { checkSession } from './access';
import { getContext } from './auth';
import { confirmCurrentPassword } from './confirm-password';
import { assertGoogleRevision } from './google-settings';
import { ADMIN_EMAIL } from './membership';
import { currentSession, prepareGoogleChallenge } from './mfa';
import { transaction } from './storage';

/** The OIDC callback verifies signature, issuer, audience, nonce and expiry before calling this module. */
export type GoogleIdentity = { subject: string; email: string; emailVerified: boolean; hostedDomain?: string };
type LocalSession = { userId: string; sessionId: string };
const denied = () => new AppError('FORBIDDEN', 'Esta conta Google não tem acesso. Entre com o acesso local para verificar seu vínculo.');
const identitySchema = z.object({
  subject: z.string().min(1).max(255).regex(/^[!-~]+$/),
  email: z.email().max(254),
  emailVerified: z.literal(true),
  hostedDomain: z.string().min(1).max(253).regex(/^[a-zA-Z0-9.-]+$/).optional(),
});

function verifiedIdentity(identity: GoogleIdentity) {
  const validated = identitySchema.safeParse(identity);
  if (!validated.success) throw denied();
  return { ...validated.data, email: validated.data.email.toLowerCase() };
}

function targetForLogin(db: DatabaseSync, identity: GoogleIdentity) {
  const existing = db.prepare('SELECT user_id FROM console_google_identity WHERE subject=?').get(identity.subject);
  let userId = existing?.user_id;
  if (!userId) {
    const authoritative = identity.email.endsWith('@gmail.com') || Boolean(identity.hostedDomain);
    if (!authoritative || identity.email === ADMIN_EMAIL) throw denied();
    // A support membership and credential are created atomically when an invitation is accepted.
    const support = db.prepare(`SELECT m.user_id FROM console_member m JOIN "user" u ON u.id=m.user_id
      WHERE m.role='support' AND u.email=? COLLATE NOCASE`).get(identity.email);
    if (!support || db.prepare('SELECT 1 FROM console_google_identity WHERE user_id=?').get(support.user_id)) throw denied();
    userId = support.user_id;
  }
  const member = db.prepare('SELECT u.twoFactorEnabled AS enabled FROM console_member m JOIN "user" u ON u.id=m.user_id WHERE m.user_id=?').get(userId);
  if (!member) throw denied();
  return { userId: String(userId), enrolled: Boolean(member.enabled) };
}

function bind(db: DatabaseSync, userId: string, identity: GoogleIdentity) {
  const owned = db.prepare('SELECT subject FROM console_google_identity WHERE user_id=?').get(userId);
  const linked = db.prepare('SELECT user_id FROM console_google_identity WHERE subject=?').get(identity.subject);
  if ((owned && owned.subject !== identity.subject) || (linked && linked.user_id !== userId)) throw denied();
  if (owned) db.prepare('UPDATE console_google_identity SET email=? WHERE user_id=?').run(identity.email, userId);
  else db.prepare('INSERT INTO console_google_identity(user_id,subject,email) VALUES(?,?,?)').run(userId, identity.subject, identity.email);
  // Only Google's authoritative addresses can establish possession of the matching local mailbox.
  if (identity.email.endsWith('@gmail.com') || Boolean(identity.hostedDomain)) {
    db.prepare(`UPDATE "user" SET emailVerified=1 WHERE id=? AND email=? COLLATE NOCASE
      AND EXISTS (SELECT 1 FROM console_member WHERE user_id=? AND role='support')`).run(userId, identity.email, userId);
  }
}

export async function authorizeGoogleLink(headers: Headers, password: string): Promise<LocalSession> {
  const ids = await currentSession(headers);
  const { db } = await getContext();
  checkSession(db, ids.userId, ids.sessionId);
  await confirmCurrentPassword(headers, ids.userId, password);
  checkSession(db, ids.userId, ids.sessionId);
  return ids;
}

export async function finishGoogleLink(headers: Headers, expected: LocalSession, claims: GoogleIdentity, revision: number) {
  const identity = verifiedIdentity(claims);
  const { userId, sessionId } = await currentSession(headers);
  if (userId !== expected.userId || sessionId !== expected.sessionId) throw denied();
  const { db } = await getContext();
  transaction(db, () => {
    assertGoogleRevision(db, revision);
    checkSession(db, userId, sessionId);
    const anotherMember = db.prepare('SELECT 1 FROM "user" u JOIN console_member m ON u.id=m.user_id WHERE u.email=? COLLATE NOCASE AND u.id<>?').get(identity.email, userId);
    if (anotherMember) throw denied();
    bind(db, userId, identity);
  });
}

export async function getGoogleLinkedAccount(headers: Headers) {
  const { userId, sessionId } = await currentSession(headers);
  const { db } = await getContext();
  checkSession(db, userId, sessionId);
  const link = db.prepare('SELECT email FROM console_google_identity WHERE user_id=?').get(userId);
  return link ? { email: String(link.email) } : null;
}

async function prepareSession(userId: string) {
  const { auth } = await getContext();
  const ctx = await auth.$context;
  const session = await ctx.internalAdapter.createSession(userId, false);
  const discard = () => ctx.internalAdapter.deleteSession(session.token);
  try {
    const cookie = ctx.authCookies.sessionToken;
    const headers = new Headers();
    headers.append('set-cookie', await serializeSignedCookie(cookie.name, session.token, ctx.secret, { ...cookie.attributes, maxAge: undefined }));
    const remember = ctx.authCookies.dontRememberToken;
    headers.append('set-cookie', await serializeSignedCookie(remember.name, 'true', ctx.secret, remember.attributes));
    return { headers, discard };
  } catch (error) { await discard(); throw error; }
}

export async function finishGoogleLogin(headers: Headers, claims: GoogleIdentity, revision: number) {
  const identity = verifiedIdentity(claims);
  const { db, auth } = await getContext();
  if (await auth.api.getSession({ headers })) throw new AppError('CONFLICT', 'Saia da conta atual antes de iniciar outro acesso.');
  assertGoogleRevision(db, revision);
  const initial = targetForLogin(db, identity);
  const grant = initial.enrolled
    ? await prepareGoogleChallenge(initial.userId, revision)
    : await prepareSession(initial.userId);
  try {
    transaction(db, () => {
      assertGoogleRevision(db, revision);
      const latest = targetForLogin(db, identity);
      if (latest.userId !== initial.userId || latest.enrolled !== initial.enrolled) throw denied();
      bind(db, latest.userId, identity);
    });
    return { challengeRequired: initial.enrolled, headers: grant.headers };
  } catch (error) { await grant.discard(); throw error; }
}
