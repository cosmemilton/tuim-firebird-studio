import { betterAuth } from 'better-auth';
import { productName } from '@/lib/product';
import { isAPIError } from 'better-auth/api';
import { getMigrations } from 'better-auth/db/migration';
import { nextCookies } from 'better-auth/next-js';
import { twoFactor } from 'better-auth/plugins/two-factor';
import { initConsoleTables, openStorage } from './storage';
import { canStartSession } from './access';
import { guardFactorChange, startEnrollmentCleanup } from './mfa-enrollment';
import { AppError } from '@/lib/action-result';

async function createContext() {
  const { db, secret } = openStorage();
  try {
    const origin = process.env.FIREBIRD_CONSOLE_URL || 'http://localhost:3000';
    const auth = betterAuth({
      appName: productName, database: db, secret, baseURL: origin,
      // Better Auth can put a request's full origin/referer into a diagnostic.
      // Log the category only. Unexpected Server Action failures also receive a reference.
      logger: {
        level: 'error',
        log: (_level, message) => {
          const invalidOrigin = typeof message === 'string' && message.startsWith('Invalid origin');
          const category = invalidOrigin ? 'origem recusada' : 'falha do provedor';
          console.error('[firebird-console] Autenticação:', category);
        },
      },
      emailAndPassword: { enabled: true, disableSignUp: true, minPasswordLength: 12, maxPasswordLength: 128 },
      session: { expiresIn: 8 * 60 * 60, updateAge: 60 * 60, cookieCache: { enabled: false } },
      databaseHooks: {
        session: { create: { before: async session => {
          if (!canStartSession(db, session.userId)) return false as const;
        } } },
        user: { update: { before: async (data, ctx) => {
          if ('twoFactorEnabled' in data && typeof data.twoFactorEnabled === 'boolean') {
            guardFactorChange(db, ctx?.context.session?.session, data.twoFactorEnabled);
          }
        } } },
      },
      advanced: {
        cookiePrefix: 'firebird-console',
        useSecureCookies: process.env.NODE_ENV === 'production' || new URL(origin).protocol === 'https:',
        defaultCookieAttributes: { httpOnly: true, sameSite: 'lax', path: '/' },
      },
      plugins: [twoFactor({ issuer: productName }), nextCookies()],
    });
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();
    initConsoleTables(db);
    const enrollingUsers = new Set<string>();
    startEnrollmentCleanup(db, enrollingUsers);
    return { db, auth, enrollingUsers, sendingInvitations: new Set<string>() };
  } catch (error) { db.close(); throw error; }
}

export function translateSignInError(cause: unknown): never {
  if (isAPIError(cause)) {
    switch (cause.body?.code) {
      case 'INVALID_EMAIL_OR_PASSWORD':
      case 'INVALID_EMAIL':
      case 'PASSWORD_TOO_LONG':
        throw new AppError('INVALID_CREDENTIALS', 'Usuário ou senha inválidos.');
      case 'INVALID_ORIGIN':
      case 'MISSING_OR_NULL_ORIGIN':
      case 'CROSS_SITE_NAVIGATION_LOGIN_BLOCKED':
        throw new AppError('FORBIDDEN', 'Use o endereço configurado para este console e tente novamente.');
    }
    if (cause.statusCode === 429) throw new AppError('RATE_LIMITED', 'Muitas tentativas. Aguarde antes de tentar novamente.');
  }
  throw cause;
}

type Context = Awaited<ReturnType<typeof createContext>>;
const globalState = globalThis as typeof globalThis & { firebirdConsoleContext?: Promise<Context> };

/** Lazy initialization also avoids writing data while Next.js builds route modules. */
export function getContext(): Promise<Context> {
  return globalState.firebirdConsoleContext ??= createContext().catch(error => {
    delete globalState.firebirdConsoleContext;
    throw error;
  });
}
