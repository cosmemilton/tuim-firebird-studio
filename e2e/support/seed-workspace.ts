import path from 'node:path';
import { realpathSync } from 'node:fs';
import { getContext } from '../../src/server/auth';
import { ADMIN_EMAIL, acceptInvitation, issueInvitation } from '../../src/server/membership';
import { currentSession } from '../../src/server/mfa';
import { saveFirebirdConnection, saveFirebirdCredentials } from '../../src/server/firebird-connections';
import { saveFirebirdClients } from '../../src/server/explorer-settings';
import { randomUUID } from 'node:crypto';

async function seed() {
  const root = realpathSync('.test-data');
  const data = realpathSync(process.env.FIREBIRD_CONSOLE_DATA_DIR!);
  if (path.dirname(data) !== root || !/^(e2e|preview)-/.test(path.basename(data))) throw new Error('Catálogo de demonstração fora da pasta de testes.');
  const env = process.env;
  const adminPassword = env.E2E_ADMIN_PASSWORD!;
  const supportPassword = env.E2E_WORKSPACE_PASSWORD!;
  const port = Number(env.E2E_FB_PROBE_PORT);
  if (!supportPassword || !adminPassword || !Number.isInteger(port) || !env.E2E_FB_SECOND_DB) throw new Error('Fixture incompleta.');
  const { auth, db } = await getContext();
  async function login(email: string, password: string) {
    const res = await auth.api.signInEmail({ body: { email, password }, asResponse: true });
    const headers = new Headers({ cookie: res.headers.getSetCookie().map(value => value.split(';')[0]).join('; ') });
    return { headers, ...await currentSession(headers) };
  }
  try {
    const admin = await login(ADMIN_EMAIL, adminPassword);
    const email = 'leitura@example.test';
    const invitation = await issueInvitation(admin.userId, email, admin.sessionId);
    await acceptInvitation(invitation.token, 'L. Costa', supportPassword);
    const member = await login(email, supportPassword);
    const clientKey = randomUUID();
    await saveFirebirdClients(admin.headers, { password: adminPassword, revision: 0,
      clients: [{key:clientKey,name:'Cliente de demonstração',path:env.E2E_FB_PROBE_LIBRARY!}] });
    const credentials = { username: env.E2E_FB_PROBE_USER!, password: env.E2E_FB_PROBE_PASSWORD! };
    const base = { role: env.E2E_FB_PROBE_ROLE!, host: '127.0.0.1', port, clientKey, charset: 'UTF8' };
    const shared = await saveFirebirdConnection(admin.headers, { ...base, name:'Comercial', environment:'Homologação', scope:'shared',
      database:env.E2E_FB_PROBE_DB!, shareUserIds: [member.userId] });
    await saveFirebirdCredentials(member.headers, shared.id, shared.revision, credentials);
    await saveFirebirdConnection(member.headers, { ...base, name:'Laboratório', environment:'', scope:'personal',
      database:env.E2E_FB_SECOND_DB!, credentials, shareUserIds:[] });
  } finally { db.close(); }
}
seed().catch(error => { console.error(error instanceof Error ? error.name + ': ' + error.message : 'Falha na preparação.'); process.exitCode = 1; });
