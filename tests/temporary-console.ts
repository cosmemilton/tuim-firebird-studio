import { mkdtempDisposableSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { TestContext } from 'node:test';
import { getContext } from '../src/server/auth';

// One console per test file, matching the process-wide context in the server.
export async function temporaryConsole(t: TestContext, prefix: string) {
  const directory = mkdtempDisposableSync(join(tmpdir(), prefix));
  const previous = process.env.FIREBIRD_CONSOLE_DATA_DIR;
  let db: DatabaseSync | undefined;
  t.after(() => {
    try { db?.close(); }
    finally {
      if (previous === undefined) delete process.env.FIREBIRD_CONSOLE_DATA_DIR;
      else process.env.FIREBIRD_CONSOLE_DATA_DIR = previous;
      directory.remove();
    }
  });
  process.env.FIREBIRD_CONSOLE_DATA_DIR = directory.path;
  const context = await getContext();
  db = context.db;
  return { db, auth: context.auth, directory };
}
