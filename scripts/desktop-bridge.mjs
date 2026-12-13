import { randomBytes } from 'node:crypto';

const denied = { error: 'denied' };
const unavailable = { error: 'unavailable' };

function validCommand(command, linux) {
  const { op, parts } = command ?? {};
  if (!Array.isArray(parts) || parts.length > 128 || parts.some(item => typeof item !== 'string' || item.length > 255)) return false;
  if (op !== 'list' && op !== 'pick') return false;
  if (!parts.length) return op === 'list';
  if (linux) {
    if (parts[0] !== '/' || parts.slice(1).some(item => !item || item === '.' || item === '..' || /[\/\x00-\x1f\x7f]/.test(item))) return false;
    return op === 'list' || (parts.length > 1 && /\.(fdb|gdb|ib)$/i.test(parts.at(-1)));
  }
  if (!/^[A-Z]:$/.test(parts[0]) || parts.join('\\').length > 4096) return false;
  if (parts.slice(1).some(item => !item || /[\\/:*?"<>|\x00-\x1f\x7f]|[ .]$/.test(item))) return false;
  return op === 'list' || (parts.length >= 2 && /\.(fdb|gdb|ib)$/i.test(parts.at(-1)));
}

// Next can only sign a single use of this window's private binding. The provider
// lives in the launcher, and receives no request headers, cookies or credentials.
export function createBridge(page, origin, provider) {
  return createPickerChannel(origin, provider, source => source.page === page
    && source.frame === page.mainFrame() && !page.isClosed()
    && new URL(page.url()).origin === origin && new URL(page.url()).pathname === '/');
}

export function createPickerChannel(origin, provider, trusted, linux = false) {
  const grants = new Map();
  let generation = 0;
  let pending = 0;
  function reset() {
    generation++;
    grants.clear();
  }
  function issue(recheck) {
    for (const [id, grant] of grants) if (grant.until < performance.now()) grants.delete(id);
    if (grants.size >= 8) throw new Error('Solicitações em andamento.');
    const ticket = randomBytes(32).toString('hex');
    grants.set(ticket, { recheck, until: performance.now() + 5000 });
    return ticket;
  }
  async function invoke(source, ticket, command) {
    const grant = grants.get(ticket);
    grants.delete(ticket);
    if (!grant || !trusted(source) || !validCommand(command, linux) || pending >= 3 || grant.until < performance.now()) return denied;
    const instance = generation;
    pending++;
    try {
      grant.recheck();
      const { op, parts } = command;
      const result = await provider({ op, parts });
      grant.recheck();
      if (!trusted(source) || instance !== generation) return denied;
      if (result.error) return ['limit', 'denied'].includes(result.error) ? { error: result.error } : unavailable;
      if (op === 'pick') {
        const expected = linux ? '/' + parts.slice(1).join('/') : parts.join('\\');
        return result.path === expected ? { entries: [], path: result.path } : denied;
      }
      if (!Array.isArray(result.entries)) return unavailable;
      const entries = [];
      for (const { name, kind } of result.entries) {
        if (parts.length ? !['folder', 'file'].includes(kind) : kind !== 'drive') return denied;
        if (!validCommand({ op: kind === 'file' ? 'pick' : 'list', parts: [...parts, name] }, linux)) return denied;
        entries.push({ name, kind });
      }
      return { entries };
    } catch { return denied; }
    finally { pending--; }
  }
  return { issuer: Object.freeze({ origin, issue }), invoke, reset };
}
