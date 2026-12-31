import { isBlank, readBoard, readPreviews, type BoardItem, type EmbedPreview } from './board';
import type { BoardSession } from './board-session.svelte';

/** Copied items travel as a small board file, with where they came from so that their links can be kept right. */
export type BoardCopy = { id: string; root: string; path: string; cut: boolean; items: BoardItem[]; previews: Map<string, EmbedPreview> };
export const boardMime = 'application/x-writeback-board';

// A menu can only put text on the clipboard, so the items are also kept here and used while that text is still there.
let last: { data: string; text: string } | undefined;
const lines = (text: string) => text.replace(/\r\n?/g, '\n');

/** The items for a board, and their text for anything else. */
export function copyBoard(session: Pick<BoardSession, 'root' | 'location' | 'encode'>, items: readonly BoardItem[], cut = false) {
  const board = new TextDecoder().decode(session.encode(items));
  const data = JSON.stringify({ id: crypto.randomUUID(), root: session.root, path: session.location, cut, board });
  const text = items.flatMap(item => item.type === 'text' && !isBlank(item) ? [item.text] : []).join('\n\n')
    // Never empty, or anything without text, such as files, would look like this copy.
    || (items.length > 1 ? `${items.length} whiteboard items` : 'Whiteboard item');
  return last = { data, text };
}

/** The items on the clipboard, given its text and, if a paste event brought any, its board data. */
export function copiedBoard(text: string, data = ''): BoardCopy | undefined {
  if (!data && text && last && lines(last.text) === lines(text)) data = last.data;
  if (!data) return;
  try {
    const { id, root, path, cut, board } = JSON.parse(data);
    if (![id, root, path, board].every(value => typeof value === 'string')) return;
    const bytes = new TextEncoder().encode(board), items = readBoard(bytes);
    return items?.length ? { id, root, path, cut: cut === true, items, previews: readPreviews(bytes) } : undefined;
  } catch { return; }
}
