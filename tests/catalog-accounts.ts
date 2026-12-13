import type { getContext } from '../src/server/auth';
import { ADMIN_EMAIL, acceptInvitation, bootstrapAdministrator, issueInvitation } from '../src/server/membership';
import { currentSession } from '../src/server/mfa';

type Auth = Awaited<ReturnType<typeof getContext>>['auth'];

export async function catalogAccounts(auth: Auth, password: string) {
  await bootstrapAdministrator(password);
  async function login(email: string) {
    const response = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const headers = new Headers({ cookie: response.headers.getSetCookie().map(c => c.split(';', 1)[0]).join('; ') });
    return { headers, ...await currentSession(headers) };
  }
  const admin = await login(ADMIN_EMAIL);
  async function activate(name: string) {
    const email = name + '@example.test';
    const invitation = await issueInvitation(admin.userId, email, admin.sessionId);
    await acceptInvitation(invitation.token, name, password);
    return login(email);
  }
  return { admin, activate };
}
