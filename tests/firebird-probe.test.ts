import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { AppError } from '@/lib/action-result';
import { probeFirebirdConnection, type FirebirdProbeOptions } from '@/server/firebird-probe';

const { probe } = require('../scripts/firebird-probe.cjs') as {
  probe: (options: FirebirdProbeOptions, loadDriver: () => unknown) => Promise<number>;
};
const options: FirebirdProbeOptions = {
  host: '::1', port: 3051, database: '/dados/filial.fdb', charset: 'WIN1252',
  role: 'SUPORTE', username: 'LEITOR', password: 'sênha-de-teste', libraryPath: '/cliente/libfbclient.so',
};

function nativeFixture(failure?: Error) {
  const parameters = new Map<number, unknown>();
  const calls: string[] = [];
  const dpb = {
    insertTagSync(_: unknown, tag: number) { parameters.set(tag, true); },
    insertStringSync(_: unknown, tag: number, value: string) { parameters.set(tag, value); },
    insertIntSync(_: unknown, tag: number, value: number) { parameters.set(tag, value); },
    getBufferLengthSync: () => 32,
    getBufferSync: () => Buffer.alloc(32),
    disposeSync() { calls.push('free-dpb'); },
  };
  const driver = {
    getDefaultLibraryFilename: () => 'default-client',
    createNativeClient(library: string) {
      calls.push(library);
      return {
        master: { getStatusSync: () => ({ disposeSync() { calls.push('free-status'); } }) },
        util: { getXpbBuilderSync: () => dpb },
        dispatcher: {
          async attachDatabaseAsync(_: unknown, uri: string) {
            calls.push(uri);
            if (failure) throw failure;
            return { async detachAsync() { calls.push('detach'); } };
          },
        },
        async dispose() { calls.push('free-client'); },
      };
    },
  };
  return { driver, calls, parameters };
}

test('o teste nativo usa cliente, destino, credenciais, Role e Charset do registro e encerra o attachment', async () => {
  const { driver, calls, parameters } = nativeFixture();
  assert.equal(await probe(options, () => driver), 0);
  assert.deepEqual(calls, [options.libraryPath, 'inet://[::1]:3051//dados/filial.fdb', 'detach', 'free-dpb', 'free-status', 'free-client']);
  assert.equal(parameters.get(28), options.username);
  assert.equal(parameters.get(29), options.password);
  assert.equal(parameters.get(48), 'WIN1252');
  assert.equal(parameters.get(60), 'SUPORTE');
});

test('falha ao autenticar preserva o alias e o cliente padrão e libera os recursos sem devolver texto nativo', async () => {
  const { driver, calls, parameters } = nativeFixture(new Error('Your user name and password are not defined. Dado interno.'));
  assert.equal(await probe({ ...options, host: 'localhost', database: 'TESTE', role: '', libraryPath: null }, () => driver), 11);
  assert.deepEqual(calls, ['default-client', 'inet://localhost:3051/TESTE', 'free-dpb', 'free-status', 'free-client']);
  assert.equal(parameters.has(60), false);
});

test('worker isolado devolve falha tratada para a biblioteca inexistente', async () => {
  const libraryPath = path.resolve(randomUUID() + '.dll');
  await assert.rejects(probeFirebirdConnection({ ...options, libraryPath }), (error: unknown) =>
    error instanceof AppError && error.code === 'CONNECTION_FAILED' &&
    error.message.includes('carregar o cliente Firebird') && !error.message.includes(libraryPath));
});
