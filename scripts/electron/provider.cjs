'use strict';
const { execFile } = require('node:child_process');
const { constants } = require('node:fs');
const { open, opendir, lstat, readFile } = require('node:fs/promises');
const path = require('node:path');

function windows(command) {
  return new Promise(resolve => {
    const helper = path.join(__dirname, '..', 'runtime', 'LocalDatabases.exe');
    const child = execFile(helper, [], { windowsHide: true, timeout: 10000, maxBuffer: 2097152 }, (error, stdout) => {
      if (!error) {
        try { return resolve(JSON.parse(stdout)); } catch { /* ignore malformed responses */ }
      }
      resolve({ error: 'unavailable' });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(command), 'utf8');
  });
}

async function excludedMounts() {
  const excluded = new Set(['/dev', '/proc', '/sys']);
  const mounts = await readFile('/proc/self/mountinfo', 'utf8');
  for (const line of mounts.trim().split('\n')) {
    const [fields, filesystem] = line.split(' - ');
    const name = fields.split(' ')[4].replace(/\\([0-7]{3})/g, (_, oct) => String.fromCharCode(parseInt(oct, 8)));
    if (!/^(ext[234]|xfs|btrfs|vfat|exfat|ntfs3?|zfs|tmpfs|overlay|f2fs|squashfs) /.test(filesystem)) excluded.add(name);
  }
  return excluded;
}

// Walk relative to open descriptors. Never open a database or follow a link.
async function linux({ op, parts }) {
  if (process.getuid() === 0) return { error: 'denied' };
  const mounts = await excludedMounts();
  if (mounts.has('/')) return { error: 'unavailable' };
  if (!parts.length) return { entries: [{ kind: 'drive', name: '/' }] };
  if (parts[0] !== '/' || parts.slice(1).some(n => !n || n === '.' || n === '..' || /[\/\x00-\x1f\x7f]/.test(n))) return { error: 'denied' };
  const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
  let folder = await open('/', flags);
  const database = /\.(fdb|gdb|ib)$/i;
  let base = '';
  try {
    const folders = parts.slice(1, op === 'pick' ? -1 : undefined);
    for (const name of folders) {
      base += '/' + name;
      if (mounts.has(base)) return { error: 'denied' };
      const next = await open('/proc/self/fd/' + folder.fd + '/' + name, flags);
      await folder.close();
      folder = next;
    }
    const dir = '/proc/self/fd/' + folder.fd;
    if (op === 'pick') {
      const name = parts.at(-1);
      const file = base + '/' + name;
      if (!database.test(name) || mounts.has(file)) return { error: 'denied' };
      const info = await lstat(dir + '/' + name);
      return info.isFile() && info.nlink === 1 ? { path: file } : { error: 'denied' };
    }
    const entries = [];
    let count = 0;
    for await (const { name } of await opendir(dir)) {
      if (++count > 10000) return { error: 'limit' };
      if (/[\x00-\x1f\x7f]/.test(name) || mounts.has(base + '/' + name)) continue;
      const info = await lstat(dir + '/' + name).catch(() => null);
      if (info?.isDirectory()) entries.push({ kind: 'folder', name });
      else if (info?.isFile() && info.nlink === 1 && database.test(name)) entries.push({ kind: 'file', name });
      if (entries.length > 2000) return { error: 'limit' };
    }
    entries.sort((a, b) => a.kind === b.kind ? a.name.localeCompare(b.name, 'pt-BR') : a.kind === 'folder' ? -1 : 1);
    return { entries };
  } finally { await folder.close(); }
}

exports.provider = process.platform === 'win32' ? windows : linux;
