import { expect, it } from 'vitest';
import { dropZone, leaves, paneBoxes, removePane, restorePanes, splitPane } from './panes';

const a = { id: 'a', note: 'one' };
const b = { id: 'b', note: 'two' };
const c = { id: 'c', note: 'three' };

it('lays out nested splits and collapses the adjacent divider on close', () => {
  const side = splitPane(a, 'a', b, 'side', 'right');
  const nested = splitPane(side, 'a', c, 'stack', 'top');
  expect(paneBoxes(nested).panes.map(({ id, x, y, width, height }) => [id, x, y, width, height]))
    .toEqual([['c', 0, 0, 50, 50], ['a', 0, 50, 50, 50], ['b', 50, 0, 50, 100]]);
  expect(removePane(nested, 'c')).toEqual(side);
  expect(removePane(side, 'b')).toEqual(a);
});

it('restores only known unique notes and clamps invalid ratios', () => {
  const side = splitPane(a, 'a', b, 'side', 'left');
  expect(restorePanes(side, ['one'])).toEqual(a);
  const restored = restorePanes({ ...side, ratio: 10 }, ['one', 'two'])!;
  expect(leaves(restored)).toEqual([b, a]);
  expect(paneBoxes(restored).panes[0].width).toBe(75);
  expect(restorePanes(splitPane(a, 'a', { ...b, note: 'one' }, 'duplicate', 'right'), ['one'])).toEqual(a);
});

it('maps the center and each edge to the matching preview zone', () => {
  const rect = { left: 20, top: 30, width: 800, height: 400 };
  expect(dropZone(rect, 420, 230)).toBe('center');
  expect(dropZone(rect, 35, 230)).toBe('left');
  expect(dropZone(rect, 810, 230)).toBe('right');
  expect(dropZone(rect, 420, 35)).toBe('top');
  expect(dropZone(rect, 420, 425)).toBe('bottom');
});
