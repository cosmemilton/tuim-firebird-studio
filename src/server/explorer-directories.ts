import { createHash } from 'node:crypto';
import { lstat, mkdir, opendir, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { AppError } from '@/lib/action-result';
import { isLocalFirebirdHost, type BrowseRoot, type DirectoryPage } from '@/lib/explorer-settings';

type AuthorizedRoot = BrowseRoot & { location: string; dataDirectory: string; dedicated: boolean };

function absolutePathStyle(value: string) {
  if (/^[a-z]:[\\/]/i.test(value)) return path.win32;
  if (value.startsWith('/') && !value.startsWith('//')) return path.posix;
  return null;
}

function safeSegment(segment: string) {
  return segment.length > 0 && segment.length <= 255 && !/[\x00-\x1f\x7f\\/:]/.test(segment)
    && !/[. ]$/.test(segment) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment);
}

export function absoluteDirectory(value: string) {
  const style = absolutePathStyle(value);
  if (!style) return false;
  const remainder = value.slice(style.parse(value).root.length);
  return remainder.split(style === path.win32 ? /[\\/]/ : '/').filter(Boolean).every(safeSegment);
}

// A raiz antiga local continua restrita à pasta aprovada. O caminho padrão
// acompanha a instalação e nunca é gravado como caminho absoluto no catálogo.
export function browseRootForInstallation(dataDirectory: string, legacyHost: string, legacyRoot: string): AuthorizedRoot | null {
  const dedicated = !legacyRoot || !isLocalFirebirdHost(legacyHost);
  const value = dedicated ? path.join(dataDirectory, 'bancos') : legacyRoot;
  if (!absoluteDirectory(value) || absolutePathStyle(value) !== path) return null;
  const location = path.resolve(value);
  if (location === path.parse(location).root) return null;
  const key = process.platform === 'win32' ? location.toLowerCase() : location;
  const id = createHash('sha256').update(key).digest('hex');
  return { id, label: path.basename(location), location, dataDirectory, dedicated };
}

const unavailable = () => new AppError('NOT_FOUND', 'Pasta de bancos indisponível. Confira as permissões do serviço ou informe o caminho ou alias manualmente.');

function contains(parent: string, child: string) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Walk from the filesystem root so a junction in any component of the published path is refused.
async function checkedDirectory(location: string, boundary?: string) {
  const normalized = path.resolve(location);
  const volume = path.parse(normalized).root;
  let current = volume;
  for (const segment of path.relative(volume, normalized).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = await lstat(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw unavailable();
  }
  const canonical = await realpath(normalized);
  if (boundary && !contains(boundary, canonical)) throw unavailable();
  return canonical;
}

async function checkedRoot(root: AuthorizedRoot) {
  const data = await checkedDirectory(root.dataDirectory);
  const folder = await checkedDirectory(root.location);
  // Nenhum ancestral dos dados privados, nem um irmão de bancos dentro deles.
  if (contains(folder, data) || (contains(data, folder) && !contains(path.join(data, 'bancos'), folder))) {
    throw unavailable();
  }
  if (root.dedicated && path.relative(path.join(data, 'bancos'), folder)) throw unavailable();
  return folder;
}

export async function readableBrowseRoot(root: AuthorizedRoot): Promise<BrowseRoot | null> {
  try {
    const directory = await opendir(await checkedRoot(root));
    await directory.close();
    return { id: root.id, label: root.label };
  } catch { return null; }
}

export async function prepareBrowseRoot(root: AuthorizedRoot | null) {
  if (!root) throw unavailable();
  if (root.dedicated) {
    try {
      const data = await checkedDirectory(root.dataDirectory);
      // Crie só o último nível. Não siga atalhos, nem recrie uma árvore ausente.
      await mkdir(path.join(data, 'bancos'), { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw unavailable();
    }
  }
  if (!await readableBrowseRoot(root)) throw unavailable();
}

export async function listDatabaseFiles(root: AuthorizedRoot, segments: string[]): Promise<DirectoryPage> {
  if (!Array.isArray(segments) || segments.length > 256 || !segments.every(s => typeof s === 'string' && safeSegment(s)) || segments.join('/').length > 4096) {
    throw new AppError('VALIDATION', 'Selecione uma pasta dentro da raiz autorizada.');
  }
  const directory = path.join(root.location, ...segments);
  let entries;
  try {
    // No Windows a raiz pode ter um nome curto (8.3). Compare sempre caminhos canônicos.
    const boundary = await checkedRoot(root);
    const checked = segments.length ? await checkedDirectory(directory, boundary) : boundary;
    const before = await lstat(checked);
    entries = await readdir(checked, { withFileTypes: true });
    const after = await lstat(await checkedDirectory(directory, boundary));
    if (before.dev !== after.dev || before.ino !== after.ino) throw unavailable();
  } catch { throw unavailable(); }
  const directories: string[] = [];
  const files: DirectoryPage['files'] = [];
  for (const item of entries) {
    if (!safeSegment(item.name) || item.isSymbolicLink()) continue;
    if (item.isDirectory()) directories.push(item.name);
    if (item.isFile() && /\.(?:fdb|gdb|ib)$/i.test(item.name)) {
      const file = path.join(directory, item.name);
      const stat = await lstat(file).catch(() => null);
      if (stat?.isFile() && stat.nlink === 1) files.push({ name: item.name, database: file });
    }
  }
  const collator = new Intl.Collator('pt-BR', { numeric: true });
  directories.sort(collator.compare);
  files.sort((a,b) => collator.compare(a.name, b.name));
  return { segments, directories, files };
}
