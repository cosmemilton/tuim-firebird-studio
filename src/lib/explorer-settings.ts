export type FirebirdClientOption = { key: string; name: string };
export type FirebirdClientProfile = FirebirdClientOption & { path: string };
export type ExplorerSettings = {
  enabled: boolean;
  usesInstallationFolder: boolean;
  desktopBrowse?: boolean;
  clients: FirebirdClientProfile[];
  revision: number;
};
type SettingsConfirmation = { revision: number; password: string };
export type SaveFirebirdClients = SettingsConfirmation & { clients: FirebirdClientProfile[] };
export type SaveFolderNavigation = SettingsConfirmation & { enabled: boolean };
export type BrowseRoot = { id: string; label: string };
export type ExplorerOptions = {
  clients: FirebirdClientOption[];
  browseRoot: BrowseRoot | null;
  navigationEnabled?: boolean;
  desktopBrowse?: boolean;
};
export type DirectoryPage = {
  segments: string[];
  directories: string[];
  files: { name: string; database: string }[];
};

// A navegação refere-se ao sistema de arquivos do console, sem resolução DNS.
export function isLocalFirebirdHost(host: string) {
  return typeof host === 'string' && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(host.trim().toLowerCase());
}

export function canBrowseDatabase(options: Pick<ExplorerOptions, 'browseRoot' | 'desktopBrowse'>, host: string, port: number) {
  return !!(options.browseRoot || options.desktopBrowse) && isLocalFirebirdHost(host)
    && Number.isInteger(port) && port >= 1 && port <= 65535;
}
