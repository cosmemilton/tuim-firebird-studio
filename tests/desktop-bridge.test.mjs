import assert from 'node:assert/strict';
import test from 'node:test';
import { createBridge } from '../scripts/desktop-bridge.mjs';

test('janela, origem, quadro principal, uso único e revogação antes e depois do IPC', async () => {
  const origin = 'http://127.0.0.1:45678';
  const frame = {};
  let url = origin + '/';
  const page = { url: () => url, mainFrame: () => frame, isClosed: () => false };
  const source = { page, frame };
  let allowed = true;
  let calls = 0;
  let cancel = false;
  const bridge = createBridge(page, origin, async command => {
    calls++;
    if (cancel) allowed = false;
    if (command.op === 'pick') return { path: command.parts.join('\\') };
    return { entries: [{ name: 'K:', kind: 'drive' }] };
  });
  const issue = () => bridge.issuer.issue(() => assert.ok(allowed));
  const list = { op: 'list', parts: [] };
  const denied = { error: 'denied' };
  const first = issue();
  assert.equal((await bridge.invoke(source, first, list)).entries[0].name, 'K:');
  assert.deepEqual(await bridge.invoke(source, first, list), denied);
  assert.deepEqual(await bridge.invoke({ page: {}, frame }, issue(), list), denied);
  assert.deepEqual(await bridge.invoke({ page, frame: {} }, issue(), list), denied);
  for (url of [origin + '/login', 'https://example.test/', 'about:blank', 'http://127.0.0.1:45679/']) {
    assert.deepEqual(await bridge.invoke(source, issue(), list), denied);
  }
  url = origin + '/';
  const stale = issue();
  bridge.reset();
  assert.deepEqual(await bridge.invoke(source, stale, list), denied);
  for (const parts of [['K:', '..'], ['K:', 'x\\x'], ['K:', 'a:b'], ['\\\\server\\test'], ['K:', 'file.txt']]) {
    assert.deepEqual(await bridge.invoke(source, issue(), { op: 'pick', parts }), denied);
  }
  assert.equal(calls, 1);
  const pick = { op: 'pick', parts: ['K:', 'Pasta São Luís', 'Demonstração.gdb'] };
  assert.equal((await bridge.invoke(source, issue(), pick)).path, 'K:\\Pasta São Luís\\Demonstração.gdb');
  cancel = true;
  assert.deepEqual(await bridge.invoke(source, issue(), list), denied);
  assert.deepEqual(await bridge.invoke(source, issue(), list), denied);
  assert.equal(calls, 3);
});
