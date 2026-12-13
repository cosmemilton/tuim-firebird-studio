'use server';

import type { CompareSource, ComparisonReference } from '@/lib/firebird-compare';
import { checkFirebirdComparisonAccess, compareFirebirdStructure } from '@/server/firebird-compare';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function checkFirebirdComparisonAccessAction(first: ComparisonReference, second: ComparisonReference, expectedOwnerId: string) {
  return runAction('firebird.rows.access', async () =>
    checkFirebirdComparisonAccess(await sessionHeaders(), first, second, expectedOwnerId));
}

export async function compareFirebirdStructureAction(first: CompareSource, second: CompareSource, table?: string) {
  return runAction('firebird.catalog.read', async () =>
    compareFirebirdStructure(await sessionHeaders(), first, second, table));
}
