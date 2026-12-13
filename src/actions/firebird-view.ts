'use server';

import { applyViewDefinition, loadViewDefinition, reviewViewDefinition } from '@/server/firebird-view';
import type { SchemaContext } from '@/server/firebird-structure';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function loadViewDefinitionAction(ctx:SchemaContext,name:string) {
  return runAction('firebird.object.read',async()=>loadViewDefinition(await sessionHeaders(),ctx,name));
}
export async function reviewViewDefinitionAction(ctx:SchemaContext,name:string,base:string,select:string) {
  return runAction('firebird.object.read',async()=>reviewViewDefinition(await sessionHeaders(),ctx,name,base,select));
}
export async function applyViewDefinitionAction(ctx:SchemaContext,name:string,base:string,select:string,token:string,confirmation:string) {
  return runAction('firebird.table.mutate',async()=>applyViewDefinition(await sessionHeaders(),ctx,name,base,select,token,confirmation));
}

