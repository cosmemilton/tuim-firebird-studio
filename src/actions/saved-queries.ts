'use server';

import { deleteSavedQuery, listSavedQueries, openSavedQuery, renameSavedQuery, saveQuery } from '@/server/saved-queries';
import { sessionHeaders } from '@/server/service';
import { runAction, textArgument } from './_run';

export async function listSavedQueriesAction(connectionId: string, revision: number) {
  return runAction('firebird.queries.list', async () => listSavedQueries(await sessionHeaders(), connectionId, revision));
}

export async function openSavedQueryAction(connectionId: string, revision: number, queryId: string) {
  return runAction('firebird.queries.open', async () => openSavedQuery(await sessionHeaders(), connectionId, revision, queryId));
}

export async function saveQueryAction(connectionId: string, revision: number, name: string, sql: string, expectedOwnerId: string) {
  return runAction('firebird.queries.save', async () =>
    saveQuery(await sessionHeaders(), connectionId, revision, name, sql, textArgument(expectedOwnerId)));
}

export async function renameSavedQueryAction(connectionId: string, revision: number, queryId: string, name: string) {
  return runAction('firebird.queries.rename', async () => renameSavedQuery(await sessionHeaders(), connectionId, revision, queryId, name));
}

export async function deleteSavedQueryAction(connectionId: string, revision: number, queryId: string) {
  return runAction('firebird.queries.delete', async () => deleteSavedQuery(await sessionHeaders(), connectionId, revision, queryId));
}
