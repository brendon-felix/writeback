import type { NoteSummary } from './native';
import { defaultVaultSort, type VaultSort } from './vault-sort';

export type VaultEntry = 'note' | 'folder';
export type VaultTarget = { path: string; entry: VaultEntry; noteId?: string };
export type VaultTreeAction = { kind: 'new-note' | 'new-folder'; parent: string }
  | { kind: 'rename' | 'remove'; path: string; entry: VaultEntry }
  | { kind: 'move'; path: string; entry: VaultEntry; parent?: string }
  | { kind: 'move-many'; items: VaultTarget[]; parent?: string }
  | { kind: 'remove-many'; items: VaultTarget[] };
export type VaultFolder = { path: string; folders: VaultFolder[]; notes: NoteSummary[] };

export const parentPath = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
export const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
export const joinPath = (parent: string, name: string) => parent ? `${parent}/${name}` : name;
export const containsPath = (parent: string, path: string) => path === parent || path.startsWith(`${parent}/`);
export const canMove = (path: string, entry: VaultEntry, parent: string) =>
  !!path && parentPath(path) !== parent && (entry !== 'folder' || !containsPath(path, parent));

// A selected ancestor implicitly includes its contents. Do not send both
// the folder and any descendants to a mutation, or ever mutate the root.
export function topLevelTargets(items: readonly VaultTarget[]) {
  const unique = new Map(items.filter(item => item.path).map(item => [item.path, item]));
  return [...unique.values()].filter(item => !ancestors(item.path).some(path => unique.get(path)?.entry === 'folder'));
}

export function batchMoveProblem(items: readonly VaultTarget[], parent: string, occupied: ReadonlySet<string>) {
  const moving = items.filter(item => parentPath(item.path) !== parent);
  if (!moving.length) return 'Choose a different destination folder.';
  if (items.some(item => item.entry === 'folder' && containsPath(item.path, parent))) return 'Choose a destination outside the selected folders.';
  const destinations = new Set<string>();
  for (const { path } of moving) {
    const destination = joinPath(parent, baseName(path));
    const key = destination.toLowerCase();
    if (occupied.has(key) || destinations.has(key)) return `“${destination}” already exists or would be created twice.`;
    destinations.add(key);
  }
  return '';
}

export function visibleTargets(tree: VaultFolder, expanded: ReadonlySet<string>) {
  const result: VaultTarget[] = [];
  function walk(node: VaultFolder) {
    for (const folder of node.folders) {
      result.push({ path: folder.path, entry: 'folder' });
      if (expanded.has(folder.path)) walk(folder);
    }
    for (const note of node.notes) if (note.path) result.push({ path: note.path, entry: 'note', noteId: note.id });
  }
  walk(tree);
  return result;
}

export function treeRange(rows: readonly VaultTarget[], anchor: string, target: string) {
  const from = rows.findIndex(row => row.path === anchor);
  const to = rows.findIndex(row => row.path === target);
  if (to < 0) return [];
  return rows.slice(Math.min(from < 0 ? to : from, to), Math.max(from, to) + 1).map(row => row.path);
}

export function ancestors(path: string) {
  const result: string[] = [];
  for (let parent = parentPath(path); parent; parent = parentPath(parent)) result.push(parent);
  return result;
}

/** Of files with the same name, the one sharing the most folders with the source. Undefined if several share as many. */
export function nearestPath(paths: readonly string[], source: string): string | undefined {
  if (paths.length < 2) return paths[0];
  const from = source.split('/').slice(0, -1);
  let best: string | undefined, most = -1;
  for (const path of paths) {
    const folders = path.split('/').slice(0, -1);
    let shared = 0;
    while (shared < from.length && folders[shared] === from[shared]) shared++;
    if (shared > most) { most = shared; best = path; }
    else if (shared === most) best = undefined;
  }
  return best;
}

/** Folders between the source's own and the root, nearest first. One may be the root of a vault inside this one. */
export const outerFolders = (source: string) => ancestors(parentPath(source));

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const compareNames = (a: string, b: string) => collator.compare(baseName(a), baseName(b)) || (a < b ? -1 : a > b ? 1 : 0);

export function buildVaultTree(folders: string[], notes: NoteSummary[], order: VaultSort = defaultVaultSort) {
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
  const nameDirection = order === 'name-desc' ? -1 : 1;
  const compareFiles = compareVaultFiles(order);
  for (const node of index.values()) {
    // Like Obsidian, folders stay first and alphabetical for time-based sorts.
    node.folders.sort((a, b) => nameDirection * compareNames(a.path, b.path));
    node.notes.sort(compareFiles);
  }
  return root;
}

function compareVaultFiles(order: VaultSort) {
  const nameDirection = order === 'name-desc' ? -1 : 1;
  const timeKey = order.startsWith('modified') ? 'modifiedMs' : order.startsWith('created') ? 'createdMs' : undefined;
  const timeDirection = order.endsWith('-desc') ? -1 : 1;
  return (a: NoteSummary, b: NoteSummary) => {
    if (timeKey) {
      const left = a[timeKey], right = b[timeKey];
      if (left === undefined && right !== undefined) return 1;
      if (right === undefined && left !== undefined) return -1;
      if (left !== undefined && right !== undefined && left !== right) return timeDirection * (left - right);
    }
    return nameDirection * compareNames(a.path!, b.path!);
  };
}

/** Candidate paths after an archived file, wrapping to the start of its original folder. */
export function archiveSuccessors(files: readonly NoteSummary[], path: string, order: VaultSort): string[] {
  const parent = parentPath(path);
  const siblings = files.filter(file => file.group === 'Workspace' && file.path && parentPath(file.path) === parent).sort(compareVaultFiles(order));
  const at = siblings.findIndex(file => file.path === path);
  return at < 0 ? [] : [...siblings.slice(at + 1), ...siblings.slice(0, at)].map(file => file.path!);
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
