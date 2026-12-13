'use strict';
// Dedicated process launched over a Node IPC channel. No credentials in argv.
const { createServer } = require('node:http');
const { once } = require('node:events');
const { randomBytes, timingSafeEqual } = require('node:crypto');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const localhost = '127.0.0.1';
const pages = new Set(['/', '/login', '/configuracoes', '/explorador', '/firebird/metadata-download']);
const assets = new Set(['/favicon.ico', '/login-waves.svg', '/login-database.svg']);

function permitted(req, origin, token) {
  const { socket, headers, url, method } = req;
  if (socket.localAddress !== localhost || socket.remoteAddress !== localhost
    || headers.host !== new URL(origin).host || Object.keys(headers).some(h => /^(forwarded$|x-forwarded-|x-real-ip$)/i.test(h))) return false;
  const key = headers['x-firebird-window'];
  if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key) || !timingSafeEqual(token, Buffer.from(key))) return false;
  const route = url.split('?', 1)[0];
  if (method === 'POST') {
    return pages.has(route) && headers.origin === origin && headers['sec-fetch-site'] === 'same-origin';
  }
  return ['HEAD', 'GET'].includes(method) && (pages.has(route) || assets.has(route)
    || (route.startsWith('/_next/static/') && !/(\.\.|\\|%2e|%2f|%5c)/i.test(route)));
}

async function boot({ data, transport }) {
  const token = Buffer.from(transport);
  let origin, handler;
  const server = createServer((req, res) => {
    if (!handler || !permitted(req, origin, token)) return res.writeHead(403).end();
    delete req.headers['x-firebird-window'];
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; frame-src 'none'; form-action 'self'; base-uri 'none'");
    handler(req, res).catch(() => res.destroy());
  });
  server.on('upgrade', (_request, socket) => socket.destroy());
  server.listen({ host: localhost, port: 0, exclusive: true });
  await once(server, 'listening');
  const address = server.address();
  if (address.address !== localhost) throw new Error('Bind local obrigatório.');
  origin = 'http://' + localhost + ':' + address.port;
  const config = JSON.parse(readFileSync(path.join(__dirname, '.next', 'required-server-files.json'), 'utf8')).config;
  config.outputFileTracingRoot = __dirname;
  config.distDir = '.next';
  if (config.turbopack) config.turbopack.root = __dirname;
  Object.assign(process.env, {
    NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', FIREBIRD_CONSOLE_DATA_DIR: data, FIREBIRD_CONSOLE_URL: origin,
    NEXT_SERVER_ACTIONS_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    __NEXT_PRIVATE_STANDALONE_CONFIG: JSON.stringify(config),
  });
  Object.defineProperty(process, Symbol.for('firebird-console.electron'), { value: true });
  const { createPickerChannel } = await import('./desktop-bridge.mjs');
  const { provider } = require('./provider.cjs');
  const channel = createPickerChannel(origin, provider, source => source === process && process.connected, process.platform === 'linux');
  Object.defineProperty(process, Symbol.for('firebird-console.personal-desktop'), { value: channel.issuer });
  process.on('message', async message => {
    if (message.type !== 'pick') return;
    const result = await channel.invoke(process, message.ticket, message.command);
    if (process.connected) process.send({ type: 'picked', id: message.id, result });
  });
  const app = require('next')({ dir: __dirname, dev: false, hostname: localhost, port: address.port });
  await app.prepare();
  handler = app.getRequestHandler();
  process.send({ type: 'ready', origin });
}

if (!process.send) process.exit(1);
process.once('disconnect', () => process.exit(0));
process.once('message', msg => {
  if (msg.type !== 'start') process.exit(1);
  boot(msg).catch(error => {
    console.error('Falha de inicialização local', error.code ?? error.name);
    process.exit(1);
  });
});
