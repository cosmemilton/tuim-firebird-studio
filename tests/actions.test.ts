import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AppError } from '../src/lib/action-result';
import { runAction, textArgument } from '../src/actions/_run';

test('o frontend recebe uma mensagem de negócio serializável', async () => {
  const result = await runAction('invitation.accept', async () => {
    throw new AppError('INVALID_INVITE', 'O convite expirou.');
  });
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    ok: false,
    error: { code: 'INVALID_INVITE', message: 'O convite expirou.' },
  });
});

test('a ação devolve dados serializáveis inclusive quando não tem conteúdo', async () => {
  const result = await runAction('auth.logout', async () => null);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), { ok: true, data: null });
});

test('o retorno e o log de falhas internas guardam só a referência e a operação', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  for (const cause of [new Error('segredo-que-nao-pode-sair'), new AppError('INTERNAL', 'segredo-que-nao-pode-sair')]) {
    const result = await runAction('auth.login', async () => { throw cause; });
    assert.equal(result.ok, false);
    if (result.ok) return;
    assert.equal(result.error.code, 'INTERNAL');
    assert.match(result.error.reference ?? '', /^[0-9a-f-]{36}$/);
    assert.doesNotMatch(JSON.stringify(result), /segredo-que-nao-pode-sair|stack/);
    const [{ arguments: args }] = log.mock.calls.slice(-1);
    assert.deepEqual(args[1], { operation: 'auth.login', reference: result.error.reference });
    assert.doesNotMatch(JSON.stringify(args), /segredo-que-nao-pode-sair|stack/);
  }
});

test('o contrato rejeita argumentos de tipo inválido e conserva o valor das senhas', () => {
  assert.throws(() => textArgument({ password: 'texto' }), (error) => (
    error instanceof AppError && error.code === 'VALIDATION'
  ));
  assert.equal(textArgument('  senha  '), '  senha  ');
});
