'use server';

import type { FirebirdObjectKind, FirebirdObjectRef, FirebirdRowOptions } from '@/lib/firebird-catalog';
import type { FirebirdLogin } from '@/lib/firebird-connections';
import { prepareFirebirdPlan, readCatalog, readExportTarget, readFirebirdMonitor, readMetadata, readNames, readObject, readRows, searchMetadata } from '@/server/firebird-catalog';
import { checkFirebirdResultAccess } from '@/server/firebird-connections';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function getFirebirdCatalogAction(id: string, revision: number, temporary?: FirebirdLogin) {
  return runAction('firebird.catalog.read', async () => readCatalog(await sessionHeaders(), id, revision, temporary));
}

export async function readFirebirdMonitorAction(id: string, revision: number, temporary?: FirebirdLogin) {
  return runAction('firebird.monitor.read', async () => readFirebirdMonitor(await sessionHeaders(), id, revision, temporary));
}

export async function searchFirebirdMetadataAction(id: string, revision: number, term: string, temporary?: FirebirdLogin) {
  return runAction('firebird.metadata.search', async () => searchMetadata(await sessionHeaders(), id, revision, term, temporary));
}

export async function getFirebirdNamesAction(id: string, revision: number, kind: FirebirdObjectKind, after: string, temporary?: FirebirdLogin) {
  return runAction('firebird.catalog.read', async () => readNames(await sessionHeaders(), id, revision, kind, after, temporary));
}

export async function getFirebirdObjectAction(id: string, revision: number, object: FirebirdObjectRef, temporary?: FirebirdLogin) {
  return runAction('firebird.object.read', async () => readObject(await sessionHeaders(), id, revision, object, temporary));
}

export async function extractFirebirdMetadataAction(id: string, revision: number, objects: FirebirdObjectRef[], temporary?: FirebirdLogin) {
  return runAction('firebird.metadata.extract', async () => readMetadata(await sessionHeaders(), id, revision, objects, temporary));
}

export async function getFirebirdRowsAction(id: string, revision: number, object: FirebirdObjectRef, temporary?: FirebirdLogin,
  selection?: FirebirdRowOptions, editorOwnerId?: string) {
  return runAction('firebird.rows.read', async () => readRows(await sessionHeaders(), id, revision, object, temporary, selection, editorOwnerId));
}

export async function prepareFirebirdPlanAction(id: string, revision: number, ownerId: string, object: FirebirdObjectRef,
  selection: FirebirdRowOptions, temporary?: FirebirdLogin) {
  return runAction('firebird.object.read', async () => prepareFirebirdPlan(await sessionHeaders(), id, revision, ownerId, object, selection, temporary));
}

export async function checkFirebirdResultAccessAction(id: string, revision: number, expectedOwnerId?: string) {
  return runAction('firebird.rows.access', async () => checkFirebirdResultAccess(await sessionHeaders(), id, revision, expectedOwnerId));
}

export async function getFirebirdExportTargetAction(id: string, revision: number, expectedOwnerId: string,
  name: string, temporary?: FirebirdLogin) {
  return runAction('firebird.object.read', async () =>
    readExportTarget(await sessionHeaders(), id, revision, expectedOwnerId, name, temporary));
}
