'use server';

import type { ActionResult } from '@/lib/action-result';
import type { DirectoryPage, ExplorerOptions, ExplorerSettings, SaveFirebirdClients, SaveFolderNavigation } from '@/lib/explorer-settings';
import { browseDatabaseFiles, getExplorerOptions, getExplorerSettings, saveFirebirdClients, saveFolderNavigation } from '@/server/explorer-settings';
import { sessionHeaders } from '@/server/service';
import { authorizeDesktopBrowse } from '@/server/desktop-access';
import { runAction } from './_run';

export async function getExplorerSettingsAction(): Promise<ActionResult<ExplorerSettings>> {
  return runAction('explorer.settings.read', async () => getExplorerSettings(await sessionHeaders()));
}

export async function saveFirebirdClientsAction(input: SaveFirebirdClients): Promise<ActionResult<ExplorerSettings>> {
  return runAction('explorer.clients.save', async () => saveFirebirdClients(await sessionHeaders(), input));
}

export async function saveFolderNavigationAction(input: SaveFolderNavigation): Promise<ActionResult<ExplorerSettings>> {
  return runAction('explorer.navigation.save', async () => saveFolderNavigation(await sessionHeaders(), input));
}

export async function getExplorerOptionsAction(): Promise<ActionResult<ExplorerOptions>> {
  return runAction('explorer.options', async () => getExplorerOptions(await sessionHeaders()));
}

export async function authorizeDesktopBrowseAction(host: string, port: number): Promise<ActionResult<string>> {
  return runAction('explorer.browse', async () => authorizeDesktopBrowse(await sessionHeaders(), host, port));
}

export async function browseDatabaseFilesAction(host: string, port: number, rootId: string, segments: string[]): Promise<ActionResult<DirectoryPage>> {
  return runAction('explorer.browse', async () => browseDatabaseFiles(await sessionHeaders(), host, port, rootId, segments));
}
