'use strict';
const { app, BrowserWindow, ipcMain, session, dialog, screen } = require('electron');
const { initialSize, trackWorkArea } = require('./window-size.cjs');
const { fork } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const { mkdirSync, lstatSync, readdirSync } = require('node:fs');

const resources = path.dirname(__dirname);
const transport = randomBytes(32).toString('hex');
let mainWindow, server, closing = false;
const pending = new Map();

app.enableSandbox();
app.setAppUserModelId('br.com.firebirdconsole.desktop');
app.setName('Tuim Firebird Studio');
// Keep the original data root and single-instance lock when upgrading from R3.
const profile = app.commandLine.getSwitchValue('user-data-dir');
app.setPath('userData', profile ? path.resolve(profile) : path.join(app.getPath('appData'), 'Firebird Console'));

function close() {
  if (closing) return;
  closing = true;
  if (server?.connected) server.disconnect();
  for (const done of pending.values()) done({ error: 'unavailable' });
  app.quit();
}

function fail() {
  if (closing) return;
  dialog.showErrorBox(app.getName(), 'Não foi possível abrir o Tuim. Verifique o acesso à pasta de dados do usuário e a instalação.');
  close();
}

function startServer() {
  const data = path.join(app.getPath('userData'), 'profile');
  mkdirSync(data, { recursive: true, mode: 0o700 });
  if (lstatSync(data).isSymbolicLink()) throw new Error('Perfil inválido');
  const env = {};
  for (const name of ['SystemRoot', 'WINDIR', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'HOME', 'LANG', 'TZ']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const cwd = path.join(resources, 'web');
  return new Promise((resolve, reject) => {
    const timer = setTimeout(reject, 45000);
    server = fork(path.join(cwd, 'server.js'), [], {
      cwd, env, windowsHide: true, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      execPath: path.join(resources, 'runtime', process.platform === 'win32' ? 'node.exe' : 'node'),
    });
    server.on('error', fail);
    server.once('exit', fail);
    server.on('message', message => {
      if (message.type === 'ready' && /^http:\/\/127\.0\.0\.1:\d+$/.test(message.origin)) {
        clearTimeout(timer);
        resolve(message.origin);
      } else if (message.type === 'picked') pending.get(message.id)?.(message.result);
    });
    server.send({ type: 'start', data, transport });
  });
}

function pick(event, ticket, command, origin) {
  const view = mainWindow?.webContents;
  if (!view || view.isDestroyed() || event.sender !== view || event.senderFrame !== view.mainFrame
    || new URL(view.getURL()).origin !== origin || new URL(view.getURL()).pathname !== '/'
    || !/^[a-f0-9]{64}$/.test(ticket) || !server.connected || pending.size >= 3) return { error: 'denied' };
  const id = randomBytes(16).toString('hex');
  return new Promise(resolve => {
    const timer = setTimeout(() => finish({ error: 'unavailable' }), 12000);
    function finish(result) {
      clearTimeout(timer);
      pending.delete(id);
      resolve(result);
    }
    pending.set(id, finish);
    server.send({ type: 'pick', id, ticket, command });
  });
}

function followThemeIcon(window, origin) {
  const media = path.join(resources, 'web/.next/static/media');
  const icons = new Map();
  for (const filename of readdirSync(media)) {
    if (/^tuim-(claro|escuro)\.[a-f0-9]+\.png$/.test(filename)) {
      icons.set(origin + '/_next/static/media/' + filename, path.join(media, filename));
    }
  }
  // Only the two bundled icons can reach the native API, never a renderer path.
  window.webContents.on('page-favicon-updated', (_event, urls) => {
    const icon = icons.get(urls.find(url => icons.has(url)));
    if (icon && !window.isDestroyed()) window.setIcon(icon);
  });
}

async function open() {
  const origin = await startServer();
  const isolated = session.fromPartition('desktop-' + randomBytes(12).toString('hex'), { cache: false });
  await isolated.setProxy({ mode: 'direct' });
  isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  isolated.setPermissionCheckHandler(() => false);
  const local = url => url.startsWith(origin + '/');
  mainWindow = new BrowserWindow({
    ...initialSize(screen.getPrimaryDisplay().workArea), show: false,
    title: app.getName(), backgroundColor: '#113836', icon: path.join(__dirname, 'icon.png'),
    webPreferences: { session: isolated, preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true, nodeIntegration: false, contextIsolation: true, webSecurity: true,
      webviewTag: false, allowRunningInsecureContent: false, spellcheck: false },
  });
  mainWindow.removeMenu();
  trackWorkArea(mainWindow, screen);
  followThemeIcon(mainWindow, origin);
  const view = mainWindow.webContents;
  view.setWindowOpenHandler(() => ({ action: 'deny' }));
  view.on('will-attach-webview', event => event.preventDefault());
  for (const name of ['will-navigate', 'will-redirect']) {
    view.on(name, (event, url) => { if (!local(url)) event.preventDefault(); });
  }
  isolated.webRequest.onBeforeRequest((details, callback) => {
    const allowed = local(details.url) && details.webContentsId === view.id && details.resourceType !== 'subFrame';
    callback({ cancel: !allowed });
  });
  isolated.webRequest.onBeforeSendHeaders((details, callback) => {
    if (!local(details.url) || details.webContentsId !== view.id) return callback({ cancel: true });
    details.requestHeaders['X-Firebird-Window'] = transport;
    callback({ requestHeaders: details.requestHeaders });
  });
  ipcMain.handle('console:pick', (event, ticket, command) => pick(event, ticket, command, origin));
  mainWindow.on('closed', close);
  await mainWindow.loadURL(origin + '/login');
  if (!closing) mainWindow.show();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (mainWindow && !closing) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.on('before-quit', close);
  app.on('window-all-closed', close);
  app.whenReady().then(open).catch(fail);
}
