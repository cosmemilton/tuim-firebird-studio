import { cpSync, existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
const output = '.next/standalone';
const catalogModules = [
  'schema', 'types', 'impact', 'auto', 'view', 'procedure', 'proc-psql',
  'export-stream', 'diagnostics', 'objects', 'metadata', 'relations', 'mutation',
];

function verifyRuntime() {
  const required = [
    'server.js',
    'scripts/firebird-probe.cjs',
    'scripts/firebird-catalog.cjs',
    ...catalogModules.map(name => 'scripts/firebird-catalog-' + name + '.cjs'),
    'node_modules/node-firebird-native-api/build/Release/addon.node',
  ];
  for (const file of required) {
    if (!existsSync(path.join(output, file))) {
      throw new Error('Arquivo ausente na distribuição standalone: ' + file);
    }
  }
}

function copyAssets(directory) {
  if (!existsSync(directory)) return;
  const destination = path.join(output, directory);
  mkdirSync(destination, { recursive: true });
  cpSync(directory, destination, { recursive: true });
}

verifyRuntime();
copyAssets('.next/static');
copyAssets('public');
