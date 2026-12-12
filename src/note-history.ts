export type NoteLocation = { id: string; heading?: string; position?: { line: number; column: number } };
export type NoteHistory = { entries: readonly NoteLocation[]; index: number };
export const emptyNoteHistory: NoteHistory = { entries: [], index: -1 };

function sameLocation(a: NoteLocation | undefined, b: NoteLocation) {
  return a?.id === b.id && a.heading === b.heading && a.position?.line === b.position?.line && a.position?.column === b.position?.column;
}

export function visitNote(history: NoteHistory, location: NoteLocation, previous?: NoteLocation): NoteHistory {
  const current = history.entries[history.index];
  if (sameLocation(current, location) || (current?.id === location.id && !location.heading && !location.position)) return history;
  const entries = history.entries.slice(0, history.index + 1);
  if (previous && current?.id === previous.id) entries[history.index] = previous;
  entries.push(location);
  const bounded = entries.slice(-100);
  return { entries: bounded, index: bounded.length - 1 };
}

export function historyTarget(history: NoteHistory, direction: -1 | 1, active: string, exists: (id: string) => boolean) {
  const current = active ? history.entries[history.index] : undefined;
  // The launcher isn't a note visit. Back from it returns to the last note.
  const start = !active && direction === -1 ? history.index : history.index + direction;
  for (let index = start; index >= 0 && index < history.entries.length; index += direction) {
    const entry = history.entries[index];
    if (!sameLocation(current, entry) && exists(entry.id)) return index;
  }
  return -1;
}

export function remapNoteHistory(history: NoteHistory, map: (id: string) => string | undefined): NoteHistory {
  const entries: NoteLocation[] = [];
  let index = -1;
  history.entries.forEach((entry, oldIndex) => {
    const id = map(entry.id);
    if (id === undefined) return;
    entries.push(id === entry.id ? entry : { ...entry, id });
    if (oldIndex <= history.index) index = entries.length - 1;
  });
  return { entries, index };
}
