import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { WorkspaceShortcut } from './shortcuts';

export type NoteSummary = { id: string; title: string; group: 'Workspace' | 'Capture' | 'Files'; modifiedMs: number; path?: string };
export type Note = { summary: NoteSummary; text: string; revision: string };

export type WorkspaceInfo = { kind: 'none' | 'preview' } | { kind: 'folder'; root: string; name: string };

export type VaultCatalog = { notes: NoteSummary[]; folders: string[]; recovery?: string | null };
export type VaultChange = { kind: 'new-folder'; parent: string; name: string }
  | { kind: 'relocate'; path: string; parent: string; name: string; folder: boolean }
  | { kind: 'remove'; path: string; folder: boolean };

export type FileMatch = { path: string; label: string };
export type NoteHit = { id: string; title: string; group: NoteSummary['group']; line: number; column: number; snippet: string };
export type TagCount = { name: string; count: number };
export type NoteSearchResults = { hits: NoteHit[]; truncated: boolean };
export const desktop = {
  workspace: () => invoke<WorkspaceInfo>('get_workspace'),
  chooseWorkspace: () => invoke<WorkspaceInfo | null>('choose_workspace'),
  previewWorkspace: () => invoke<WorkspaceInfo>('use_preview_workspace'),
  findFiles: (query: string, relativeTo: string | null) => invoke<FileMatch[]>('find_local_files', { query, relativeTo }),
  openFile: (path: string, relativeTo: string | null) => invoke<Note>('open_local_file', { path, relativeTo }),
  openWeb: (url: string) => invoke<void>('open_web_link', { url }),
  vaultImage: (noteId: string, path: string, wiki: boolean) => invoke<ArrayBuffer>('read_vault_image', { noteId, path, wiki }),
  browseFile: (folder: boolean, relativeTo: string | null) => invoke<Note | null>('browse_local_file', { folder, relativeTo }),
  pendingFiles: () => invoke<{ notes: Note[]; errors: string[] }>('pending_local_files'),
  onFilesOpened: (receive: () => void) => listen('local-files-opened', receive),
  onBrowseRequested: (receive: () => void) => listen('browse-file-requested', receive),
  onShortcut: (receive: (shortcut: WorkspaceShortcut) => void) => listen<WorkspaceShortcut>('workspace-shortcut', ({ payload }) => receive(payload)),
  list: () => invoke<NoteSummary[]>('list_notes'),
  tags: (drafts: Record<string, string>) => invoke<TagCount[]>('list_tags', { drafts }),
  search: (query: string, drafts: Record<string, string>) => invoke<NoteSearchResults>('search_notes', { query, drafts }),
  read: (id: string) => invoke<Note>('read_note', { id }),
  save: (id: string, text: string, revision: string) => invoke<Note>('save_note', { id, text, revision }),
  createNote: (text: string | null = null, folder?: string, name?: string) => invoke<Note>('create_note', { text, folder, name }),
  vaultCatalog: () => invoke<VaultCatalog>('vault_catalog'),
  changeVault: (action: VaultChange) => invoke<VaultCatalog>('change_vault_tree', { action }),
  workspaceReady: () => invoke<void>('workspace_ready'),
  finishWorkspaceExit: () => invoke<void>('finish_workspace_exit'),
  onExitRequested: (receive: () => void) => listen('workspace-exit-requested', receive),
};
