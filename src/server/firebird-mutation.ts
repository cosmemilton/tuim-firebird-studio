import { z } from 'zod';
import { AppError } from '@/lib/action-result';
import type { FirebirdLogin } from '@/lib/firebird-connections';
import type { FirebirdMutation } from '@/lib/firebird-mutation';
import { withFirebirdAccess } from './firebird-connections';
import { runFirebirdWorker } from './firebird-probe';

const identifier = z.string().min(1).max(63).regex(/^[^\x00-\x1f]+$/)
  .refine(name => name.trimEnd() === name && name !== '__proto__' && name.isWellFormed());
const cell = z.string().max(8191).refine(value => !value.includes('\0') && value.isWellFormed()).nullable();
const values = z.record(identifier, cell).refine(row => Object.keys(row).length <= 128);
const length = z.number().int().min(1).max(8191);
const columns = z.array(identifier).min(1).max(128).refine(names => new Set(names).size === names.length);
const changes = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('insert'), values }),
  z.strictObject({ op: z.literal('update'), values, original: values }),
  z.strictObject({ op: z.literal('delete'), original: values }),
  z.strictObject({ op: z.literal('addColumn'), name: identifier,
    type: z.enum(['INTEGER', 'BIGINT', 'DATE', 'TIMESTAMP', 'BOOLEAN', 'VARCHAR']), length: length.optional() }),
  z.strictObject({ op: z.literal('renameColumn'), name: identifier, to: identifier }),
  z.strictObject({ op: z.literal('resizeColumn'), name: identifier, length }),
  z.strictObject({ op: z.literal('dropColumn'), name: identifier }),
  z.strictObject({ op: z.enum(['trigger', 'index']), name: identifier, active: z.boolean() }),
  z.strictObject({ op: z.enum(['triggers', 'indexes']), active: z.boolean() }),
  z.strictObject({ op: z.enum(['clear', 'dropTable']) }),
  z.strictObject({ op: z.enum(['createView', 'createProcedure']), name: identifier, columns }),
]);

export function validatedChange(table: string, change: FirebirdMutation, confirmation: string): FirebirdMutation {
  if (!identifier.safeParse(table).success || confirmation !== table) {
    throw new AppError('VALIDATION', 'Confirme o nome exato da tabela antes de aplicar a alteração.');
  }
  const parsed = changes.safeParse(change);
  if (!parsed.success) throw new AppError('VALIDATION', 'Confira a operação, os nomes e os valores informados.');
  const data = parsed.data;
  if (data.op === 'addColumn' && (data.type === 'VARCHAR') !== (data.length !== undefined)) {
    throw new AppError('VALIDATION', 'Informe o tamanho apenas para colunas VARCHAR, entre 1 e 8.191.');
  }
  if ((data.op === 'update' || data.op === 'delete') && !Object.keys(data.original).length) {
    throw new AppError('VALIDATION', 'Recarregue a linha original antes de continuar.');
  }
  if (data.op === 'update' && !Object.keys(data.values).length) {
    throw new AppError('VALIDATION', 'Informe pelo menos uma alteração.');
  }
  return data;
}

export async function mutateFirebirdTable(headers: Headers, id: string, revision: number, table: string,
  change: FirebirdMutation, confirmation: string, temporary?: FirebirdLogin) {
  const validated = validatedChange(table, change, confirmation);
  if (['addColumn','dropColumn','renameColumn','resizeColumn'].includes(validated.op))
    throw new AppError('VALIDATION', 'Revise a alteração de coluna no editor de estrutura antes de aplicá-la.');
  return withFirebirdAccess(headers, id, revision, temporary, (options, authorizeCommit) =>
    runFirebirdWorker<{ affected: number }>(options, { mode: 'mutation', table, change: validated }, authorizeCommit));
}
