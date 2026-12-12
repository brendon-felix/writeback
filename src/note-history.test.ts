import { expect, it } from 'vitest';
import { emptyNoteHistory, historyTarget, remapNoteHistory, visitNote } from './note-history';

const exists = () => true;
const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
const abc = visitNote(visitNote(visitNote(emptyNoteHistory, a), b), c);

it('walks both directions and drops the forward branch on a new visit', () => {
  expect(historyTarget(abc, -1, 'c', exists)).toBe(1);
  expect(historyTarget(abc, 1, 'c', exists)).toBe(-1);
  const back = { ...abc, index: 1 };
  expect(historyTarget(back, 1, 'b', exists)).toBe(2);
  expect(visitNote(back, b)).toBe(back);
  expect(visitNote(back, { id: 'd' })).toEqual({ entries: [a, b, { id: 'd' }], index: 2 });
  expect(historyTarget(back, -1, '', exists)).toBe(1);
});

it('can return to the previous position after jumping within a note', () => {
  const previous = { ...a, position: { line: 2, column: 3 } };
  const heading = { ...a, heading: 'Example' };
  const jump = visitNote(visitNote(emptyNoteHistory, a), heading, previous);
  expect(jump.entries).toEqual([previous, heading]);
  expect(historyTarget(jump, -1, 'a', exists)).toBe(0);
  expect(historyTarget({ ...jump, index: 0 }, 1, 'a', exists)).toBe(1);
});

it('skips missing notes and keeps the cursor aligned across vault renames and deletions', () => {
  expect(historyTarget(abc, -1, 'c', id => id !== 'b')).toBe(0);
  const remapped = remapNoteHistory(abc, id => id === 'b' ? undefined : id === 'c' ? 'renamed' : id);
  expect(remapped).toEqual({ entries: [a, { id: 'renamed' }], index: 1 });
  expect(historyTarget(remapped, -1, 'renamed', exists)).toBe(0);
});

it('caps the history at 100 visits', () => {
  let history = emptyNoteHistory;
  for (let i = 0; i < 150; i++) history = visitNote(history, { id: `${i}` });
  expect(history.entries).toHaveLength(100);
  expect(history.entries[0]).toEqual({ id: '50' });
  expect(history.index).toBe(99);
});
