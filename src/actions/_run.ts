import { randomUUID } from 'node:crypto';
import { AppError, type ActionResult } from '../lib/action-result';
import { isElectronDesktop, requireWebConsole } from '../server/electron-mode';

type Operation =
  | 'desktop.initialize'
  | 'auth.login'
  | 'auth.logout'
  | 'auth.password.request'
  | 'auth.password.replace'
  | 'mail.history.read'
  | 'mail.history.retry'
  | 'google.login'
  | 'google.link'
  | 'google.link.status'
  | 'google.settings.read'
  | 'google.settings.save'
  | 'smtp.settings.read'
  | 'smtp.settings.save'
  | 'explorer.settings.read'
  | 'explorer.clients.save'
  | 'explorer.navigation.save'
  | 'explorer.options'
  | 'explorer.browse'
  | 'firebird.connections.read'
  | 'firebird.catalog.read'
  | 'firebird.monitor.read'
  | 'firebird.object.read'
  | 'firebird.metadata.extract'
  | 'firebird.metadata.search'
  | 'firebird.queries.list'
  | 'firebird.queries.open'
  | 'firebird.queries.save'
  | 'firebird.queries.rename'
  | 'firebird.queries.delete'
  | 'firebird.table.mutate'
  | 'firebird.rows.read'
  | 'firebird.rows.access'
  | 'firebird.connections.save'
  | 'firebird.connections.test'
  | 'firebird.connections.remove'
  | 'firebird.credentials.save'
  | 'mfa.state'
  | 'mfa.begin'
  | 'mfa.cancel'
  | 'mfa.disable'
  | 'mfa.confirm'
  | 'mfa.recovery.read'
  | 'mfa.recovery.acknowledge'
  | 'mfa.verify'
  | 'mfa.policy'
  | 'invitation.create'
  | 'invitation.create.send'
  | 'invitation.send'
  | 'invitation.link'
  | 'invitation.accept'
  | 'invitation.revoke'
  | 'console.state';

// Keep web-only Server Actions unreachable even if called from another route.
function checkMode(operation: Operation) {
  if (operation === 'desktop.initialize') {
    if (!isElectronDesktop()) throw new AppError('FORBIDDEN', 'Esta instalação não permite configurar o Administrator pelo navegador.');
    return;
  }
  if (operation === 'auth.login' || operation === 'auth.logout' || operation === 'console.state'
    || operation.startsWith('firebird.') || operation === 'explorer.settings.read' || operation === 'explorer.clients.save'
    || operation === 'explorer.options' || operation === 'explorer.browse') return;
  requireWebConsole();
}

export function textArgument(value: unknown): string {
  if (typeof value !== 'string') {
    throw new AppError('VALIDATION', 'Confira os dados enviados e tente novamente.');
  }
  return value;
}

/** Retorna valores simples que o React consegue transportar em produção. */
export async function runAction<T>(
  operation: Operation,
  perform: () => Promise<T>,
): Promise<ActionResult<T>> {
  try {
    checkMode(operation);
    return { ok: true, data: await perform() };
  } catch (cause) {
    if (cause instanceof AppError && cause.code !== 'INTERNAL') {
      return { ok: false, error: { code: cause.code, message: cause.message } };
    }

    const reference = randomUUID();
    // Mensagens de drivers ou bibliotecas podem carregar senhas, tokens ou SQL.
    console.error('[firebird-console] Falha em Server Action', { operation, reference });
    return {
      ok: false,
      error: {
        code: 'INTERNAL',
        message: 'Não foi possível concluir a operação. Tente novamente.',
        reference,
      },
    };
  }
}
