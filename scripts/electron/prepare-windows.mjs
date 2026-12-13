import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';

const source = path.resolve('.next/standalone');
const target = path.resolve(process.argv[2]);
const tools = path.resolve(process.argv[3]);
const app = path.join(target, 'resources/app');
const web = path.join(target, 'resources/web');
const runtime = path.join(target, 'resources/runtime');
const electron = path.join(tools, 'electron');
const json = file => JSON.parse(readFileSync(file, 'utf8'));
const copy = (from, to) => cpSync(from, to, { recursive: true, dereference: false });
const version = json('package.json').version;
const forbid = /(^|[\\/])(?:\.env[^\\/]*|\.test-data|\.git|\.npmrc|\.aws|\.next[\\/]cache|installation\.key|[^\\/]*\.(?:sqlite(?:-.+)?|fdb|ib|gdb|pem|key|pfx|bak|log|dmp|pdb|trace))$/i;
if (!existsSync(path.join(source, 'server.js')) || process.platform !== 'win32' || process.arch !== 'x64'
  || process.versions.node.split('.')[0] !== '24' || existsSync(target)) throw new Error('Use um build completo, um destino novo e o Node 24 Windows x64.');
if (readFileSync(path.join(electron, 'version'), 'utf8').trim() !== '45.7.0') throw new Error('Versão do Electron inesperada.');
for (const dir of [app, web, runtime]) mkdirSync(dir, { recursive: true });
for (const entry of readdirSync(electron)) {
  if (['resources', 'electron.exe'].includes(entry)) continue;
  copy(path.join(electron, entry), path.join(target, entry));
}
const icon = readFileSync('public/favicon.ico');
const offsets = Array.from({ length: icon.readUInt16LE(4) }, (_, i) => 6 + i * 16);
// ICO stores a 256-pixel dimension as a zero byte.
const largest = offsets.sort((a, b) => (icon[b] || 256) - (icon[a] || 256))[0];
const offset = icon.readUInt32LE(largest + 12);
const launcher = icon.subarray(offset, offset + icon.readUInt32LE(largest + 8));
if (!launcher.equals(readFileSync('src/components/ui/tuim-escuro.png'))) {
  throw new Error('O ícone de 256 px do instalador não corresponde à arte escura do Tuim.');
}
writeFileSync(path.join(app, 'icon.png'), launcher);
writeFileSync(path.join(app, 'icon.ico'), icon);
const toolsRequire = createRequire(pathToFileURL(path.join(tools, 'tools.cjs')));
const pe = await import(pathToFileURL(toolsRequire.resolve('pe-library')));
const res = await import(pathToFileURL(toolsRequire.resolve('resedit')));
const executable = pe.NtExecutable.from(readFileSync(path.join(electron, 'electron.exe')), { ignoreCert: true });
const resources = pe.NtExecutableResource.from(executable);
const groups = res.Resource.IconGroupEntry.fromEntries(resources.entries);
for (const group of groups) {
  res.Resource.IconGroupEntry.replaceIconsForResource(resources.entries, group.id, group.lang, res.Data.IconFile.from(icon).icons.map(item => item.data));
}
for (const info of res.Resource.VersionInfo.fromEntries(resources.entries)) {
  const [major, minor, patch] = version.split('.').map(Number);
  info.setFileVersion(major, minor, patch, 0, 1033);
  info.setProductVersion(major, minor, patch, 0, 1033);
  info.setStringValues({ lang: 1033, codepage: 1200 }, {
    ProductName: 'Tuim Firebird Studio', FileDescription: 'Tuim Firebird Studio', OriginalFilename: 'Firebird Console.exe',
    InternalName: 'firebird-console', CompanyName: 'Tuim Firebird Studio',
  });
  info.outputToResourceEntries(resources.entries);
}
resources.outputResource(executable);
writeFileSync(path.join(target, 'Firebird Console.exe'), Buffer.from(executable.generate()));
writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'firebird-console', version, productName: 'Tuim Firebird Studio', main: 'main.cjs' }));
for (const name of ['main.cjs', 'preload.cjs', 'window-size.cjs']) copy('scripts/electron/' + name, path.join(app, name));
copy(process.execPath, path.join(runtime, 'node.exe'));
copy(path.join(path.dirname(process.execPath), 'LICENSE'), path.join(runtime, 'LICENSE-node.txt'));
execFileSync(path.join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),
  ['/nologo', '/codepage:65001', '/target:exe', '/platform:x64', '/optimize+', '/r:System.Web.Extensions.dll',
    '/out:' + path.join(runtime, 'LocalDatabases.exe'), path.resolve('scripts/windows/LocalDatabases.cs')], { windowsHide: true, stdio: 'inherit' });

const manifest = json(path.join(source, '.next/required-server-files.json'));
if (Object.keys(manifest.config.env).length) throw new Error('Não inclua variáveis no build.');
const localPaths = new Set([process.cwd(), manifest.appDir, manifest.config.outputFileTracingRoot].filter(Boolean));
const preview = json(path.join(source, '.next/prerender-manifest.json')).preview;
const serverKey = json(path.join(source, '.next/server/server-reference-manifest.json')).encryptionKey;
const secrets = [serverKey, ...Object.values(preview)].filter(v => typeof v === 'string' && v.length > 12);
function sanitize(text) {
  for (const root of localPaths) {
    text = text.replaceAll(encodeURIComponent(root), encodeURIComponent('/console'));
    text = text.replaceAll(root.replaceAll('\\', '/'), '/console');
    for (const level of [8, 4, 2, 1]) text = text.replaceAll(root.replaceAll('\\', '\\'.repeat(level)), '/console');
  }
  for (const secret of secrets) text = text.replaceAll(secret, 'disabled-in-desktop');
  return text;
}

function stage(dir) {
  for (const entry of readdirSync(path.join(source, dir), { withFileTypes: true })) {
    const relative = path.join(dir, entry.name);
    const destination = path.join(web, relative);
    const from = path.join(source, relative);
    if (entry.isSymbolicLink() || forbid.test(relative)) throw new Error('Entrada inesperada no build: ' + relative);
    if (entry.isDirectory()) {
      mkdirSync(destination, { recursive: true });
      stage(relative);
    } else if (entry.isFile()) {
      if (dir === 'scripts' && !/^firebird-[\w-]+\.cjs$/.test(entry.name)) throw new Error('Script não autorizado.');
      if (/\.map$|\.nft\.json$/.test(relative)) continue;
      mkdirSync(path.dirname(destination), { recursive: true });
      if (dir.startsWith('.next') && /\.(?:js|json|html|rsc|txt)$/.test(relative)) {
        const text = sanitize(readFileSync(from, 'utf8'));
        writeFileSync(destination, text);
      } else copy(from, destination);
    }
  }
}
for (const dir of ['.next', 'node_modules', 'scripts']) stage(dir);
for (const name of ['favicon.ico', 'login-database.svg', 'login-waves.svg']) copy(path.join(source, 'public', name), path.join(web, 'public', name));
copy('scripts/desktop-bridge.mjs', path.join(web, 'desktop-bridge.mjs'));
copy('scripts/electron/provider.cjs', path.join(web, 'provider.cjs'));
copy('scripts/electron/server.cjs', path.join(web, 'server.js'));
writeFileSync(path.join(web, 'package.json'), JSON.stringify({ name: 'console-backend', private: true, version }));
const verify = 'const driver = require("node-firebird-driver-native");if(typeof driver.createNativeClient !== "function") process.exit(1);require("node-firebird-native-api");';
execFileSync(path.join(runtime, 'node.exe'), ['-e', verify], { cwd: web, windowsHide: true });
const sha = file => createHash('sha256').update(readFileSync(file)).digest('hex');
console.log(JSON.stringify({ version, node: process.version, addon: sha(path.join(web, 'node_modules/node-firebird-native-api/build/Release/addon.node')) }));
