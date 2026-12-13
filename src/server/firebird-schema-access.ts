import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { FirebirdLogin } from '@/lib/firebird-connections';
import { checkFirebirdResultAccess, withFirebirdAccess } from './firebird-connections';
import { runFirebirdWorker } from './firebird-probe';
import { currentSession } from './mfa';

export type SchemaContext = {
  id: string;
  revision: number;
  ownerId: string;
  temporary?: FirebirdLogin;
};

export const schemaObjectName = z.string().min(1).max(63).refine(name =>
  name === name.trimEnd() && name !== '__proto__' && name.isWellFormed() && !/[\x00-\x1f\x7f]/.test(name));

export async function authorizeSchemaAccess(headers: Headers, context: SchemaContext) {
  const session = await currentSession(headers);
  if (context?.ownerId !== session.userId) {
    throw new AppError('FORBIDDEN', 'A conta mudou. Abra a conexão novamente.');
  }
  await checkFirebirdResultAccess(headers, context.id, context.revision, context.ownerId);
  return session.sessionId;
}

// The editor owns the validation, signature and commit for its own type of change.
// This path only reads definitions and previews changes.
export async function inspectSchema<T extends object>(headers: Headers, context: SchemaContext, request: object): Promise<T> {
  const { id, revision, temporary } = context;
  const result = await withFirebirdAccess(headers, id, revision, temporary, options =>
    runFirebirdWorker<T | { issue: string }>(options, { ...request, mode: 'schema' }));
  if ('issue' in result) throw new AppError('VALIDATION', String(result.issue));
  return result;
}
