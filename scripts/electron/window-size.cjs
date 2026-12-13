'use strict';

// Electron exposes the work area and BrowserWindow bounds in the same logical
// pixels. Applying the display's scale factor a second time would hide controls.
function minimumSize({ width, height }) {
  return { minWidth: Math.min(1024, width), minHeight: Math.min(700, height) };
}

function initialSize(area) {
  return { width: Math.min(1370, area.width), height: Math.min(890, area.height), ...minimumSize(area) };
}

function fitToWorkArea(bounds, area) {
  const { minWidth, minHeight } = minimumSize(area);
  const width = Math.max(minWidth, Math.min(bounds.width, area.width));
  const height = Math.max(minHeight, Math.min(bounds.height, area.height));
  return {
    x: Math.max(area.x, Math.min(bounds.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(bounds.y, area.y + area.height - height)),
    width, height,
  };
}

function trackWorkArea(window, screen) {
  let currentArea;
  let fitOnRestore = false;
  let timer;
  function update() {
    if (window.isDestroyed() || window.isMinimized()) return;
    const bounds = window.getBounds();
    const area = screen.getDisplayMatching(bounds).workArea;
    const changed = !currentArea || Object.keys(area).some(key => area[key] !== currentArea[key]);
    if (changed) {
      const { minWidth, minHeight } = minimumSize(area);
      currentArea = area;
      window.setMinimumSize(minWidth, minHeight);
    }
    // Keep the native maximize and full-screen states. Refit on restore.
    if (window.isMaximized() || window.isFullScreen()) {
      fitOnRestore = true;
      return;
    }
    const next = fitToWorkArea(bounds, area);
    const resized = bounds.width !== next.width || bounds.height !== next.height;
    if (resized || ((changed || fitOnRestore) && (bounds.x !== next.x || bounds.y !== next.y))) window.setBounds(next);
    fitOnRestore = false;
  }
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(update, 120);
  }
  const displayEvents = ['display-metrics-changed', 'display-removed', 'display-added'];
  for (const event of displayEvents) screen.on(event, schedule);
  for (const event of ['move', 'resize', 'restore', 'unmaximize', 'leave-full-screen']) window.on(event, schedule);
  window.once('closed', () => {
    clearTimeout(timer);
    for (const event of displayEvents) screen.removeListener(event, schedule);
  });
  update();
}

module.exports = { minimumSize, initialSize, fitToWorkArea, trackWorkArea };
