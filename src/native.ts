import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export type NoteSummary = { id: string; title: string; group: 'Workspace' | 'Capture'; modifiedMs: number };
export type Note = { summary: NoteSummary; text: string; revision: string };

export const desktop = {
  list: () => invoke<NoteSummary[]>('list_notes'),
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
