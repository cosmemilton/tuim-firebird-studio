import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import { test } from 'node:test';
import size from '../scripts/electron/window-size.cjs';

const large = { x: 0, y: 0, width: 1920, height: 1040 };
const small = { x: -900, y: 32, width: 900, height: 620 };

test('início e mínimo em pixels lógicos respeitam a área útil por eixo', () => {
  assert.deepEqual(size.initialSize(large), { width: 1370, height: 890, minWidth: 1024, minHeight: 700 });
  assert.deepEqual(size.initialSize(small), { width: 900, height: 620, minWidth: 900, minHeight: 620 });
  assert.deepEqual(size.initialSize({ width: 1280, height: 680 }), {
    width: 1280, height: 680, minWidth: 1024, minHeight: 680,
  });
  assert.deepEqual(size.minimumSize({ width: 980, height: 800 }), { minWidth: 980, minHeight: 700 });
});

test('mudar de monitor ou DPI mantém a janela acessível e restaura o mínimo', async () => {
  let bounds = { x: 200, y: 100, width: 1300, height: 840 };
  let area = large;
  let minimum;
  let maximized = false;
  const window = Object.assign(new EventEmitter(), {
    isDestroyed: () => false, isMinimized: () => false, isMaximized: () => maximized, isFullScreen: () => false,
    getBounds: () => bounds, setBounds: next => { bounds = next; },
    setMinimumSize: (...values) => { minimum = values; },
  });
  const screen = Object.assign(new EventEmitter(), { getDisplayMatching: () => ({ workArea: area, scaleFactor: 1.5 }) });
  size.trackWorkArea(window, screen);
  assert.deepEqual(minimum, [1024, 700]);
  area = small;
  window.emit('move');
  await wait(180);
  assert.deepEqual(bounds, small);
  assert.deepEqual(minimum, [900, 620]);
  maximized = true;
  area = large;
  screen.emit('display-metrics-changed');
  await wait(180);
  assert.deepEqual(minimum, [1024, 700]);
  assert.deepEqual(bounds, small);
  maximized = false;
  window.emit('unmaximize');
  await wait(180);
  assert.deepEqual(bounds, { x: 0, y: 32, width: 1024, height: 700 });
  window.emit('closed');
  assert.deepEqual(screen.eventNames(), []);
});
