'use server';

import type { ConnectionCredentials, ConnectionInput, FirebirdLogin } from '@/lib/firebird-connections';
import { getFirebirdExplorer, removeFirebirdConnection, saveFirebirdConnection, saveFirebirdCredentials, testFirebirdConnection, testFirebirdDraft } from '@/server/firebird-connections';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function getFirebirdExplorerAction() {
  return runAction('firebird.connections.read', async () => getFirebirdExplorer(await sessionHeaders()));
}

export async function saveFirebirdConnectionAction(input: ConnectionInput) {
  return runAction('firebird.connections.save', async () => saveFirebirdConnection(await sessionHeaders(), input));
}

export async function testFirebirdConnectionAction(id: string, revision: number, credentials?: FirebirdLogin) {
  return runAction('firebird.connections.test', async () => testFirebirdConnection(await sessionHeaders(), id, revision, credentials));
}

export async function testFirebirdDraftAction(input: ConnectionInput) {
  return runAction('firebird.connections.test', async () => testFirebirdDraft(await sessionHeaders(), input));
}

export async function removeFirebirdConnectionAction(id: string, revision: number) {
  return runAction('firebird.connections.remove', async () => removeFirebirdConnection(await sessionHeaders(), id, revision));
}

export async function saveFirebirdCredentialsAction(id: string, revision: number, credentials: ConnectionCredentials) {
  return runAction('firebird.credentials.save', async () => saveFirebirdCredentials(await sessionHeaders(), id, revision, credentials));
}
