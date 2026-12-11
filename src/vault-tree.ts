import type { NoteSummary } from './native';

export type VaultEntry = 'note' | 'folder';
export type VaultTreeAction = { kind: 'new-note' | 'new-folder'; parent: string }
  | { kind: 'rename' | 'remove'; path: string; entry: VaultEntry }
  | { kind: 'move'; path: string; entry: VaultEntry; parent?: string };
export type VaultFolder = { path: string; folders: VaultFolder[]; notes: NoteSummary[] };

export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const joinPath = (parent: string, name: string) => parent ? `${parent}/${name}` : name;
export const containsPath = (parent: string, path: string) => path === parent || path.startsWith(`${parent}/`);
export const canMove = (path: string, entry: VaultEntry, parent: string) =>
  !!path && parentPath(path) !== parent && (entry !== 'folder' || !containsPath(path, parent));

export function ancestors(path: string) {
  const result: string[] = [];
  for (let parent = parentPath(path); parent; parent = parentPath(parent)) result.push(parent);
  return result;
}

export function buildVaultTree(folders: string[], notes: NoteSummary[]) {
  const root: VaultFolder = { path: '', folders: [], notes: [] };
  const index = new Map([['', root]]);
  function folder(path: string): VaultFolder {
    const known = index.get(path);
    if (known) return known;
    const item: VaultFolder = { path, folders: [], notes: [] };
    index.set(path, item);
    folder(parentPath(path)).folders.push(item);
    return item;
  }
  for (const path of folders) folder(path);
  for (const note of notes) if (note.group === 'Workspace' && note.path) folder(parentPath(note.path)).notes.push(note);
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const compare = (a: string, b: string) => collator.compare(baseName(a), baseName(b)) || (a < b ? -1 : a > b ? 1 : 0);
  for (const node of index.values()) {
    node.folders.sort((a, b) => compare(a.path, b.path));
    node.notes.sort((a, b) => compare(a.path!, b.path!));
  }
  return root;
}

export function vaultPaths(notes: NoteSummary[]) {
  const paths = new Map<string, string>();
  for (const note of notes) if (note.group === 'Workspace' && note.path) paths.set(note.id, note.path);
  return paths;
}

export function relocatedPaths(affected: Map<string, string>, next: NoteSummary[], path: string, destination?: string) {
  const destinationIds = new Map([...vaultPaths(next)].map(([id, path]) => [path, id]));
  return new Map([...affected].filter(([, previous]) => containsPath(path, previous))
    .map(([id, previous]) => [id, destination === undefined ? undefined : destinationIds.get(destination + previous.slice(path.length))]));
}

export function noteName(name: string) {
  return /\.(md|markdown)$/i.test(name) ? name : `${name}.md`;
}
