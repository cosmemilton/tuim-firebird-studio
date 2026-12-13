import { authorizeDesktopBrowseAction } from '@/actions/explorer-settings';
import type { ActionResult } from './action-result';

type Entry = { name: string; kind: 'drive' | 'folder' | 'file' };
type Directory = { entries: Entry[]; path?: string };
const messages = {
  denied: 'Acesso negado. Confira a pasta e as permissões da sua conta no computador.',
  limit: 'Esta pasta é grande demais para a listagem. Informe o caminho manualmente.',
  unavailable: 'Não foi possível abrir a pasta local. Tente novamente ou informe o caminho manualmente.',
};

declare global {
  interface Window {
    firebirdLocalPicker?: (grant: string, request: { op: 'list' | 'pick'; parts: string[] }) =>
      Promise<Directory | { error: keyof typeof messages }>;
  }
}

export async function browseDesktop(host: string, port: number, op: 'list' | 'pick', parts: string[]): Promise<ActionResult<Directory>> {
  try {
    if (window.firebirdLocalPicker) {
      const grant = await authorizeDesktopBrowseAction(host, port);
      if (!grant.ok) return grant;
      const result = await window.firebirdLocalPicker(grant.data, { op, parts });
      if (!('error' in result)) return { ok: true, data: result };
      return { ok: false, error: { code: 'FORBIDDEN', message: messages[result.error] } };
    }
  } catch { /* The private window or session may have closed during navigation. */ }
  return { ok: false, error: { code: 'FORBIDDEN', message: messages.unavailable } };
}
