import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '@/lib/action-result';
import { canBrowseDatabase } from '@/lib/explorer-settings';
import { checkSession } from './access';
import { getContext } from './auth';
import { currentSession } from './mfa';
import { isElectronDesktop } from './electron-mode';

// Only the private launcher installs this issuer. No filesystem method is
// registered on the Next server and the browser never posts a directory.
const launcher = Symbol.for('firebird-console.personal-desktop');
type Desktop = { origin: string; issue: (recheck: () => void) => string };

export function personalDesktop(db: DatabaseSync) {
  const desktop = (process as NodeJS.Process & { [launcher]?: Desktop })[launcher];
  if (!desktop) return;
  const personal = db.prepare(`
    SELECT 1 WHERE EXISTS (SELECT 1 FROM console_member WHERE role='admin')
      AND NOT EXISTS (SELECT 1 FROM console_member WHERE role <> 'admin')
      AND NOT EXISTS (SELECT 1 FROM console_invitation
                      WHERE used_at IS NULL AND revoked_at IS NULL AND expires_at > ?)
  `).get(Date.now());
  return personal ? desktop : undefined;
}

const denied = () => new AppError('FORBIDDEN', 'Navegação local indisponível. Confira sua sessão ou informe o caminho manualmente.');

export async function authorizeDesktopBrowse(headers: Headers, host: string, port: number) {
  const session = await currentSession(headers);
  const { db } = await getContext();
  const desktop = personalDesktop(db);
  if (!desktop || headers.get('origin') !== desktop.origin || headers.get('sec-fetch-site') !== 'same-origin'
    || !canBrowseDatabase({ desktopBrowse: true, browseRoot: null }, host, port)) throw denied();

  const settings = db.prepare(isElectronDesktop()
    ? 'SELECT revision FROM console_explorer_settings WHERE id=1'
    : 'SELECT revision FROM console_explorer_settings WHERE id=1 AND enabled=1');
  const revision = settings.get()?.revision;
  function recheck() {
    const { viewer } = checkSession(db, session.userId, session.sessionId);
    if (viewer.role !== 'admin' || revision === undefined || settings.get()?.revision !== revision
      || personalDesktop(db) !== desktop) throw denied();
  }
  recheck();
  return desktop.issue(recheck);
}
