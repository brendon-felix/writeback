import type { SearchSort } from './search-options';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type { WorkspaceShortcut } from './shortcuts';
import type { PenSample } from './pen-ink';
import type { TrashDestination } from './file-locations';

export type NoteSummary = { id: string; title: string; group: 'Workspace' | 'Capture' | 'Files'; modifiedMs: number; createdMs?: number; path?: string; attachment?: boolean; generic?: boolean };
export type Note = { summary: NoteSummary; text: string; revision: string };

export type WorkspaceInfo = { kind: 'none' | 'preview' } | { kind: 'folder'; root: string; name: string };

export type KnownVault = { root: string; name: string; available: boolean };

export type VaultLinkUpdate = { id: string; previous: string; revision: string; changes: { from: number; to: number; insert: string }[] };
export type VaultCatalog = { notes: NoteSummary[]; folders: string[]; attachments?: string[]; files?: string[]; attachmentTimes?: Record<string, Pick<NoteSummary, 'modifiedMs' | 'createdMs'>>; recovery?: string | null; linkUpdates?: VaultLinkUpdate[]; linkWarnings?: number };
export type VaultChange = { kind: 'new-folder'; parent: string; name: string }
  | { kind: 'relocate'; path: string; parent: string; name: string; folder: boolean; updateLinks?: boolean }
  | { kind: 'remove'; path: string; folder: boolean; destination: TrashDestination }
  | { kind: 'archive'; root: string; path: string; parent: string };

export type FolderEntry = { name: string; folder: boolean; supported: boolean };
export type FolderListing = { base: string; entries: FolderEntry[] };
export type NoteHit = { id: string; title: string; group: NoteSummary['group']; line: number; column: number; snippet: string; ranges?: [number, number][]; titleRanges?: [number, number][] };
export type AttachmentSelection = { token: string; names: string[] };
export type AttachmentDrop = AttachmentSelection & { x: number; y: number };
export type ContextMenuChoice = { request: number; index: number };
export type ImportedAttachments = { paths: string[]; errors: string[] };

function filePayload(details: Record<string, string>, data: Uint8Array) {
  const header = new TextEncoder().encode(JSON.stringify(details));
  const body = new Uint8Array(4 + header.length + data.byteLength);
  new DataView(body.buffer).setUint32(0, header.length, true);
  body.set(header, 4);
  body.set(data, 4 + header.length);
  return body;
}

async function importAttachment(root: string, name: string, file: File, folder: string) {
  return invoke<string>('import_attachment', filePayload({ root, name, ...(folder ? { folder } : {}) }, new Uint8Array(await file.arrayBuffer())));
}

export type TagCount = { name: string; count: number };
export type SearchHighlight = { kind: 'text' | 'regex' | 'tag'; text: string; matchCase: boolean };
export type NoteQueryResults = { hits: NoteHit[]; truncated: boolean; highlights: SearchHighlight[] };
export type NoteSearchResults = { hits: NoteHit[]; truncated: boolean };
export type AliasEntry = { id: string; aliases: string[] };
export type AliasMention = { id: string; title: string; line: number; column: number; matched: string; snippet: string; revision: string };
export type AliasMentions = { hits: AliasMention[]; truncated: boolean };
export const desktop = {
  workspace: () => invoke<WorkspaceInfo>('get_workspace'),
  chooseWorkspace: () => invoke<WorkspaceInfo | null>('choose_workspace'),
  knownVaults: () => invoke<KnownVault[]>('known_vaults'),
  openKnownWorkspace: (root: string) => invoke<WorkspaceInfo>('open_known_workspace', { root }),
  previewWorkspace: () => invoke<WorkspaceInfo>('use_preview_workspace'),
  listFolder: (path: string, relativeTo: string | null) => invoke<FolderListing>('list_local_folder', { path, relativeTo }),
  openFile: (path: string, relativeTo: string | null) => invoke<Note>('open_local_file', { path, relativeTo }),
  openFileInDefaultApp: (id: string) => invoke<void>('open_file_in_default_app', { id }),
  revealFileInManager: (id: string) => invoke<void>('reveal_file_in_manager', { id }),
  showVaultTrash: (root: string) => invoke<void>('show_vault_trash', { root }),
  openWeb: (url: string) => invoke<void>('open_web_link', { url }),
  copyText: (text: string) => invoke<void>('plugin:clipboard-manager|write_text', { text }),
  /** Fails if the clipboard holds no text. */
  readText: () => invoke<string>('plugin:clipboard-manager|read_text'),
  importAttachment,
  importDrop: (root: string, token: string, names: string[], folder: string) =>
    invoke<ImportedAttachments>('import_dropped_attachments', { root, token, names, ...(folder ? { folder } : {}) }),
  prepareClipboard: () => invoke<AttachmentSelection | null>('prepare_clipboard_attachments'),
  readAttachment: (root: string, path: string) => invoke<ArrayBuffer>('read_vault_attachment', { root, path }),
  readEditable: async (root: string, path: string) => {
    const result = await invoke<ArrayBuffer>('read_editable_file', { root, path });
    const revision = new TextDecoder().decode(result.slice(0, 64));
    if (!/^[0-9a-f]{64}$/.test(revision) || result.byteLength <= 64) throw Error('Invalid file response.');
    return { revision, bytes: result.slice(64) };
  },
  saveEditable: (root: string, path: string, revision: string, bytes: Uint8Array) =>
    invoke<string>('save_editable_file', filePayload({ root, path, revision }, bytes)),
  attachments: (root: string) => invoke<string[]>('list_vault_attachments', { root }),
  onAttachmentDrop: (receive: (drop: AttachmentDrop) => void) => listen<AttachmentDrop>('attachment-drop', ({ payload }) => receive(payload)),
  vaultImage: (noteId: string, path: string, wiki: boolean) => invoke<ArrayBuffer>('read_vault_image', { noteId, path, wiki }),
  browseFile: (relativeTo: string | null) => invoke<Note | null>('browse_local_file', { relativeTo }),
  pendingFiles: () => invoke<{ notes: Note[]; errors: string[] }>('pending_local_files'),
  onFilesOpened: (receive: () => void) => listen('local-files-opened', receive),
  onPenSample: (receive: (sample: PenSample) => void) => listen<PenSample>('pen-sample', ({ payload }) => receive(payload)),
  onVaultFilesChanged: (receive: (root: string) => void) => listen<string>('vault-files-changed', ({ payload }) => receive(payload)),
  onBrowseRequested: (receive: () => void) => listen('browse-file-requested', receive),
  onShortcut: (receive: (shortcut: WorkspaceShortcut) => void) => listen<WorkspaceShortcut>('workspace-shortcut', ({ payload }) => receive(payload)),
  popupContextMenu: (request: number, items: (string | null)[], x: number, y: number, checkedIndex?: number) => invoke<void>('popup_context_menu', { request, items, x, y, checkedIndex }),
  onContextMenuChoice: (receive: (choice: ContextMenuChoice) => void) => listen<ContextMenuChoice>('context-menu-choice', ({ payload }) => receive(payload)),
  list: () => invoke<NoteSummary[]>('list_notes'),
  tags: (drafts: Record<string, string>) => invoke<TagCount[]>('list_tags', { drafts }),
  aliases: () => invoke<AliasEntry[]>('list_aliases'),
  aliasMentions: (id: string, drafts: Record<string, string>) => invoke<AliasMentions>('alias_mentions', { id, drafts }),
  query: (query: string, drafts: Record<string, string>, matchCase: boolean, sort: SearchSort) => invoke<NoteQueryResults>('query_notes', { query, drafts, matchCase, sort }),
  search: (query: string, drafts: Record<string, string>) => invoke<NoteSearchResults>('search_notes', { query, drafts }),
  read: (id: string) => invoke<Note>('read_note', { id }),
  save: (id: string, text: string, revision: string) => invoke<Note>('save_note', { id, text, revision }),
  createNote: (text: string | null = null, folder?: string, name?: string, defaultFolder?: string) =>
    invoke<Note>('create_note', { text, folder, name, defaultFolder }),
  vaultCatalog: () => invoke<VaultCatalog>('vault_catalog'),
  changeVault: (action: VaultChange) => invoke<VaultCatalog>('change_vault_tree', { action }),
  workspaceReady: () => invoke<void>('workspace_ready'),
  finishWorkspaceExit: () => invoke<void>('finish_workspace_exit'),
  onExitRequested: (receive: () => void) => listen('workspace-exit-requested', receive),
};
