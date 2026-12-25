export type ViewPosition = { anchor: number; head: number; scroll: number };
export type NoteLocation = { id: string; heading?: string; position?: { line: number; column: number }; resume?: ViewPosition; openedFrom?: 'gallery' | 'tree' | 'link' };
export type ViewLocation = NoteLocation | { galleryPath: string; scroll?: number } | { searchQuery: string; scroll?: number };
export type ViewHistory = { entries: readonly ViewLocation[]; index: number };
export const emptyViewHistory: ViewHistory = { entries: [], index: -1 };

function sameLocation(a: ViewLocation | undefined, b: ViewLocation) {
  if (!a) return false;
  if ('galleryPath' in b) return 'galleryPath' in a && a.galleryPath === b.galleryPath;
  if ('searchQuery' in b) return 'searchQuery' in a && a.searchQuery === b.searchQuery;
  return 'id' in a && a.id === b.id && a.heading === b.heading
    && a.position?.line === b.position?.line && a.position?.column === b.position?.column;
}

export function visitView(history: ViewHistory, location: ViewLocation, previous?: NoteLocation): ViewHistory {
  const current = history.entries[history.index];
  const sameNote = current && 'id' in current && 'id' in location && current.id === location.id;
  if (sameLocation(current, location) || (sameNote && 'id' in location && !location.heading && !location.position)) return history;
  const entries = history.entries.slice(0, history.index + 1);
  if (previous && current && 'id' in current && current.id === previous.id) entries[history.index] = previous;
  entries.push(location);
  const bounded = entries.slice(-100);
  return { entries: bounded, index: bounded.length - 1 };
}

export function historyTarget(history: ViewHistory, direction: -1 | 1, hasView: boolean, exists: (entry: ViewLocation) => boolean) {
  const current = hasView ? history.entries[history.index] : undefined;
  // The launcher isn't a visit. Back from it returns to the last view.
  const start = !hasView && direction === -1 ? history.index : history.index + direction;
  for (let index = start; index >= 0 && index < history.entries.length; index += direction) {
    const entry = history.entries[index];
    if (!sameLocation(current, entry) && exists(entry)) return index;
  }
  return -1;
}

export function remapViewHistory(history: ViewHistory, map: (entry: ViewLocation) => ViewLocation | undefined): ViewHistory {
  const entries: ViewLocation[] = [];
  let index = -1;
  history.entries.forEach((entry, oldIndex) => {
    const next = map(entry);
    if (!next) return;
    entries.push(next);
    if (oldIndex <= history.index) index = entries.length - 1;
  });
  return { entries, index };
}
