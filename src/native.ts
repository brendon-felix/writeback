import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { WorkspaceShortcut } from './shortcuts';

export type NoteSummary = { id: string; title: string; group: 'Workspace' | 'Capture' | 'Files'; modifiedMs: number; path?: string };
export type Note = { summary: NoteSummary; text: string; revision: string };

export type FileMatch = { path: string; label: string };
export type NoteHit = { id: string; title: string; group: NoteSummary['group']; line: number; column: number; snippet: string };
export type NoteSearchResults = { hits: NoteHit[]; truncated: boolean };
export const desktop = {
  findFiles: (query: string, relativeTo: string | null) => invoke<FileMatch[]>('find_local_files', { query, relativeTo }),
  openFile: (path: string, relativeTo: string | null) => invoke<Note>('open_local_file', { path, relativeTo }),
  browseFile: (folder: boolean, relativeTo: string | null) => invoke<Note | null>('browse_local_file', { folder, relativeTo }),
  pendingFiles: () => invoke<{ notes: Note[]; errors: string[] }>('pending_local_files'),
  onFilesOpened: (receive: () => void) => listen('local-files-opened', receive),
  onBrowseRequested: (receive: () => void) => listen('browse-file-requested', receive),
  onShortcut: (receive: (shortcut: WorkspaceShortcut) => void) => listen<WorkspaceShortcut>('workspace-shortcut', ({ payload }) => receive(payload)),
  list: () => invoke<NoteSummary[]>('list_notes'),
  search: (query: string, drafts: Record<string, string>) => invoke<NoteSearchResults>('search_notes', { query, drafts }),
  read: (id: string) => invoke<Note>('read_note', { id }),
  save: (id: string, text: string, revision: string) => invoke<Note>('save_note', { id, text, revision }),
  capture: (text: string) => invoke<Note>('save_capture', { text }),
  openCapture: () => invoke<void>('open_capture'),
  closeCapture: () => invoke<void>('close_capture'),
  hasShortcut: () => invoke<boolean>('has_capture_shortcut'),
  workspaceReady: () => invoke<void>('workspace_ready'),
  finishWorkspaceExit: () => invoke<void>('finish_workspace_exit'),
  onExitRequested: (receive: () => void) => listen('workspace-exit-requested', receive),
  onCapture: (receive: (summary: NoteSummary) => void) => listen<NoteSummary>('capture-saved', ({ payload }) => receive(payload)),
};
