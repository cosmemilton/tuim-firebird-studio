'use server';

import type { DomainSnapshot, SchemaDraft, SchemaImpactItem, SchemaSnapshot } from '@/lib/firebird-schema';
import { commitSchema, readSchema, reviewSchema, type SchemaContext } from '@/server/firebird-structure';
import { sessionHeaders } from '@/server/service';
import { runAction } from './_run';

export async function readTableSchemaAction(ctx:SchemaContext, table:string) {
  return runAction('firebird.object.read', async()=>readSchema<SchemaSnapshot>(await sessionHeaders(),ctx,'snapshot',table));
}
export async function readDomainAction(ctx:SchemaContext,name:string) {
  return runAction('firebird.object.read',async()=>readSchema<DomainSnapshot>(await sessionHeaders(),ctx,'domain',name));
}
export async function inspectColumnAction(ctx:SchemaContext,table:string,name:string) {
  return runAction('firebird.object.read',async()=>readSchema<SchemaImpactItem[]>(await sessionHeaders(),ctx,'impact',table,name));
}
export async function reviewSchemaAction(ctx:SchemaContext,table:string,base:string,draft:SchemaDraft) {
  return runAction('firebird.object.read',async()=>reviewSchema(await sessionHeaders(),ctx,table,base,draft));
}
export async function applySchemaAction(ctx:SchemaContext,table:string,base:string,draft:SchemaDraft,token:string,confirmation:string) {
  return runAction('firebird.table.mutate',async()=>commitSchema(await sessionHeaders(),ctx,table,base,draft,token,confirmation));
}
