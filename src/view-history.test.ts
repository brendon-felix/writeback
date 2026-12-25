import { expect, it } from 'vitest';
import { emptyViewHistory, historyTarget, remapViewHistory, visitView } from './view-history';

const exists = () => true;
const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
const abc = visitView(visitView(visitView(emptyViewHistory, a), b), c);

it('walks both directions and drops the forward branch on a new visit', () => {
  expect(historyTarget(abc, -1, true, exists)).toBe(1);
  expect(historyTarget(abc, 1, true, exists)).toBe(-1);
  const back = { ...abc, index: 1 };
  expect(historyTarget(back, 1, true, exists)).toBe(2);
  expect(visitView(back, b)).toBe(back);
  expect(visitView(back, { id: 'd' })).toEqual({ entries: [a, b, { id: 'd' }], index: 2 });
  expect(historyTarget(back, -1, false, exists)).toBe(1);
});

it('can return to the previous position after jumping within a note', () => {
  const previous = { ...a, position: { line: 2, column: 3 } };
  const heading = { ...a, heading: 'Example' };
  const jump = visitView(visitView(emptyViewHistory, a), heading, previous);
  expect(jump.entries).toEqual([previous, heading]);
  expect(historyTarget(jump, -1, true, exists)).toBe(0);
  expect(historyTarget({ ...jump, index: 0 }, 1, true, exists)).toBe(1);
});

it('skips missing notes and keeps the cursor aligned across vault renames and deletions', () => {
  expect(historyTarget(abc, -1, true, entry => !('id' in entry) || entry.id !== 'b')).toBe(0);
  const remapped = remapViewHistory(abc, entry => 'id' in entry && entry.id === 'b' ? undefined
    : 'id' in entry && entry.id === 'c' ? { ...entry, id: 'renamed' } : entry);
  expect(remapped).toEqual({ entries: [a, { id: 'renamed' }], index: 1 });
  expect(historyTarget(remapped, -1, true, exists)).toBe(0);
});

it('walks between notes and individual Gallery folders without adding duplicate visits', () => {
  const root = { galleryPath: '' }, trips = { galleryPath: 'Trips' };
  const history = [a, root, trips, b].reduce((history, entry) => visitView(history, entry), emptyViewHistory);
  const gallery = { ...history, index: 2 };
  expect(historyTarget(history, -1, true, exists)).toBe(2);
  expect(historyTarget(gallery, -1, true, exists)).toBe(1);
  expect(historyTarget(gallery, 1, true, exists)).toBe(3);
  expect(historyTarget(gallery, -1, false, exists)).toBe(2);
  expect(visitView(gallery, { ...trips })).toBe(gallery);
  expect(visitView(gallery, a).entries).toEqual([a, root, trips, a]);
  expect(historyTarget(history, -1, true, entry => !('galleryPath' in entry) || entry.galleryPath !== 'Trips')).toBe(1);
});

it('remaps Gallery destinations without changing note destinations', () => {
  const gallery = visitView(visitView(visitView(emptyViewHistory, a), { galleryPath: 'Trips' }), { galleryPath: 'Trips/Plans' });
  const renamed = remapViewHistory(gallery, entry => 'galleryPath' in entry
    ? { galleryPath: entry.galleryPath.replace('Trips', 'Travel') } : entry);
  expect(renamed).toEqual({ entries: [a, { galleryPath: 'Travel' }, { galleryPath: 'Travel/Plans' }], index: 2 });
  expect(remapViewHistory(renamed, entry => 'galleryPath' in entry ? undefined : entry)).toEqual({ entries: [a], index: 0 });
});

it('caps the history at 100 visits', () => {
  let history = emptyViewHistory;
  for (let i = 0; i < 150; i++) history = visitView(history, { id: `${i}` });
  expect(history.entries).toHaveLength(100);
  expect(history.entries[0]).toEqual({ id: '50' });
  expect(history.index).toBe(99);
});

it('keeps searches with different queries as separate history stops', () => {
  const history = visitView(visitView(visitView(emptyViewHistory, { searchQuery: 'one' }), { id: 'a' }), { searchQuery: 'two' });
  expect(history.entries).toHaveLength(3);
  expect(visitView(history, { searchQuery: 'two' })).toBe(history);
  expect(historyTarget(history, -1, true, entry => 'searchQuery' in entry)).toBe(0);
});
