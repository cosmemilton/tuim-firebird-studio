import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '@/lib/action-result';
import { transaction } from './storage';

const WINDOW = 15 * 60_000;
const identifierBucket = (identifier: string) => 'account:' + createHash('sha256').update(identifier).digest('hex');
export function clearLoginFailures(db: DatabaseSync, identifier: string) {
  db.prepare('DELETE FROM console_login_limit WHERE bucket=?').run(identifierBucket(identifier));
}

/** Reserve attempts before costly password verification. Limits survive a process restart. */
export function reserveLogin(db: DatabaseSync, identifier: string, now = Date.now()) {
  transaction(db, () => {
    db.prepare('DELETE FROM console_login_limit WHERE until_ms<=?').run(now);
    for (const [key, limit, interval] of [["site", 120, 60_000], [identifierBucket(identifier), 10, WINDOW]] as const) {
      const row = db.prepare('SELECT attempts FROM console_login_limit WHERE bucket=?').get(key);
      if (row && Number(row.attempts) >= limit) throw new AppError('RATE_LIMITED', 'Muitas tentativas de acesso. Aguarde alguns minutos e tente novamente.');
      db.prepare('INSERT INTO console_login_limit(bucket,attempts,until_ms) VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1').run(key, now + interval);
    }
  });
}
