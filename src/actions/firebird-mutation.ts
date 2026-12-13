'use server';

import type { FirebirdLogin } from '@/lib/firebird-connections';
import type { FirebirdMutation } from '@/lib/firebird-mutation';
import { mutateFirebirdTable } from '@/server/firebird-mutation';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function mutateFirebirdTableAction(id: string, revision: number, table: string,
  change: FirebirdMutation, confirmation: string, temporary?: FirebirdLogin) {
  return runAction('firebird.table.mutate', async () =>
    mutateFirebirdTable(await sessionHeaders(), id, revision, table, change, confirmation, temporary));
}
