import { vaultSortGroups, type VaultSort } from './vault-sort';

export type SearchSort = 'relevance' | VaultSort;
export const searchSortGroups: ReadonlyArray<ReadonlyArray<{ order: SearchSort; label: string }>> = [
  [{ order: 'relevance', label: 'Relevance' }], ...vaultSortGroups,
];
export const searchSortLabel = (sort: SearchSort) => searchSortGroups.flat().find(({ order }) => order === sort)!.label;
export function readSearchSort(value: unknown): SearchSort {
  return searchSortGroups.flat().find(({ order }) => order === value)?.order ?? 'relevance';
}

export const searchFilters: ReadonlyArray<ReadonlyArray<{ label: string; insert: string; caret?: number }>> = [
  [{ label: 'File name (file:)', insert: 'file:' }, { label: 'Path (path:)', insert: 'path:' },
    { label: 'Content only (content:)', insert: 'content:' }, { label: 'Tag (tag:)', insert: 'tag:#' },
    { label: 'Property ([name:value])', insert: '[]', caret: 1 }],
  [{ label: 'Same line (line:)', insert: 'line:()', caret: 6 }, { label: 'Same block (block:)', insert: 'block:()', caret: 7 },
    { label: 'Same section (section:)', insert: 'section:()', caret: 9 }],
  [{ label: 'Any task (task:)', insert: 'task:' }, { label: 'Open task (task-todo:)', insert: 'task-todo:' },
    { label: 'Completed task (task-done:)', insert: 'task-done:' }],
  [{ label: 'Exact phrase ("…")', insert: '""', caret: 1 }, { label: 'Either term (OR)', insert: 'OR ' },
    { label: 'Exclude (-)', insert: '-' }, { label: 'Regular expression (/…/)', insert: '//', caret: 1 }],
];

/** Search selected text literally, even if it looks like an operator. */
export function literalQuery(text: string) {
  const term = text.trim();
  return !term || /^[\p{L}\p{M}\p{N}_]+$/u.test(term) && term !== 'OR' ? term : `"${term.replace(/["\\]/g, '\\$&')}"`;
}
