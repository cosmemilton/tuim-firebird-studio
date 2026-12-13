import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { chromium } from '@playwright/test';
import { createBridge } from './desktop-bridge.mjs';

const localhost = '127.0.0.1';
const launcher = Symbol.for('firebird-console.personal-desktop');
const privateHeader = 'x-console-private-window';

// Forward one intercepted request directly over IPv4. Neither Chromium nor a
// configured proxy receives the transport key. Redirects must pass the gate again.
async function serveWindow(route, page, origin, key) {
  const incoming = route.request();
  const url = new URL(incoming.url());
  if (url.origin !== origin || incoming.frame() !== page.mainFrame() || !['GET', 'HEAD', 'POST'].includes(incoming.method())) {
    return route.abort();
  }
  const headers = await incoming.allHeaders();
  // Interception occurs before Chromium attaches Fetch Metadata and cookies.
  // Derive the site only from the actual frame and the browser's Origin.
  if (incoming.method() === 'POST') {
    if (new URL(page.mainFrame().url()).origin !== origin || headers.origin !== origin
      || (headers['sec-fetch-site'] && headers['sec-fetch-site'] !== 'same-origin')) return route.abort();
    headers['sec-fetch-site'] = 'same-origin';
  }
  // The URL filter in Playwright omits Secure cookies on HTTP loopback even
  // when Chromium accepted them. Limit to this isolated profile and exact host.
  const cookies = (await page.context().cookies()).filter(({ domain, path }) =>
    domain === localhost && (url.pathname === path || url.pathname.startsWith(path.endsWith('/') ? path : path + '/')));
  headers.cookie = cookies.map(({ name, value }) => name + '=' + value).join('; ');
  const body = incoming.postDataBuffer();
  const response = await new Promise((resolve, reject) => {
    const req = request({
      hostname: localhost, port: Number(url.port), path: url.pathname + url.search,
      method: incoming.method(), agent: false,
      headers: { ...headers, host: url.host, 'accept-encoding': 'identity', [privateHeader]: key },
    }, resolve);
    req.setTimeout(120000, () => req.destroy());
    req.on('error', reject);
    req.end(body);
  });
  const result = {};
  for (const [name, value] of Object.entries(response.headers)) {
    if (!['connection', 'keep-alive', 'transfer-encoding', 'content-length'].includes(name)) {
      result[name] = Array.isArray(value) ? value.join('\n') : value;
    }
  }
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  return route.fulfill({ status: response.statusCode, headers: result, body: Buffer.concat(chunks) });
}

function privateRequest(req, origin, key) {
  const { socket, headers } = req;
  return socket.localAddress === localhost && socket.remoteAddress === localhost
    && headers[privateHeader] === key && headers.host === new URL(origin).host
    && !Object.keys(headers).some(name => /^(forwarded$|x-forwarded-|x-real-ip$)/.test(name))
    && /^\/(?![\/\\])/.test(req.url)
    && (req.method !== 'POST' || (headers.origin === origin && headers['sec-fetch-site'] === 'same-origin'));
}

export async function startDesktop({ provider, launchOptions }) {
  if (process[launcher]) throw new Error('Janela já iniciada.');
  const key = randomBytes(32).toString('hex');
  let browser, app, handler, origin, bridge, closed;
  const server = createServer((req, res) => {
    if (!handler || !privateRequest(req, origin, key)) {
      res.writeHead(403).end();
      return;
    }
    delete req.headers[privateHeader];
    res.setHeader('Content-Security-Policy', "frame-src 'none'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; connect-src 'self'; form-action 'self'");
    handler(req, res).catch(() => res.destroy());
  });
  server.on('upgrade', (_req, socket) => socket.destroy());
  async function close() {
    if (closed) return;
    closed = true;
    bridge?.reset();
    delete process[launcher];
    server.close();
    server.closeAllConnections();
    await browser?.close();
    await app?.close();
  }
  try {
    server.listen({ host: localhost, port: 0, exclusive: true });
    await once(server, 'listening');
    const address = server.address();
    if (address.address !== localhost) throw new Error('Endereço local obrigatório.');
    origin = 'http://' + localhost + ':' + address.port;
    process.env.NODE_ENV = 'production';
    process.env.FIREBIRD_CONSOLE_URL = origin;
    const { default: next } = await import('next');
    app = next({ dev: false, hostname: localhost, port: address.port, dir: process.cwd() });
    await app.prepare();
    handler = app.getRequestHandler();
    browser = await chromium.launch({ ...launchOptions, args: ['--no-proxy-server', '--disable-extensions'] });
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: null });
    const page = await context.newPage();
    context.on('page', other => { if (other !== page) void other.close().catch(() => {}); });
    await context.routeWebSocket('**/*', socket => socket.close());
    await context.route('**/*', route => serveWindow(route, page, origin, key).catch(() => route.abort().catch(() => {})));
    bridge = createBridge(page, origin, provider);
    process[launcher] = bridge.issuer;
    await page.exposeBinding('firebirdLocalPicker', bridge.invoke);
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) bridge.reset(); });
    page.on('close', bridge.reset);
    await page.goto(origin + '/login', { waitUntil: 'domcontentloaded' });
    return { page, origin, close };
  } catch (error) {
    await close();
    throw error;
  }
}
