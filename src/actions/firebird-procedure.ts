'use server';

import type { ProcedureDraft, ProcedureOperation } from '@/lib/firebird-procedure';
import { applyProcedure, loadProcedure, reviewProcedure } from '@/server/firebird-procedure';
import type { SchemaContext } from '@/server/firebird-structure';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function loadProcedureAction(ctx: SchemaContext, operation: ProcedureOperation, name: string) {
  return runAction('firebird.object.read', async () => loadProcedure(await sessionHeaders(), ctx, operation, name));
}

export async function reviewProcedureAction(ctx: SchemaContext, operation: ProcedureOperation, name: string,
  base: string, draft: ProcedureDraft) {
  return runAction('firebird.object.read', async () =>
    reviewProcedure(await sessionHeaders(), ctx, operation, name, base, draft));
}

export async function applyProcedureAction(ctx: SchemaContext, operation: ProcedureOperation, name: string,
  base: string, draft: ProcedureDraft, token: string, confirmation: string, confirmedDestination: string) {
  return runAction('firebird.table.mutate', async () =>
    applyProcedure(await sessionHeaders(), ctx, operation, name, base, draft, token, confirmation, confirmedDestination));
}
