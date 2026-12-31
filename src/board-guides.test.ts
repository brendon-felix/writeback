import { describe, expect, it } from 'vitest';
import { alignBox, alignEdge, alignScale, findGuides } from './board-guides';

const box = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const targets = [{ id: 'a', box: box(100, 100, 100, 60) }, { id: 'b', box: box(400, 300, 80, 40) }];

describe('alignment guides', () => {
  it('pulls the nearest edge or middle, each way on its own', () => {
    expect(alignBox(box(203, 500, 50, 20), targets, 6)).toEqual({ x: -3, y: 0 });
    expect(alignBox(box(123, 296, 50, 20), targets, 6)).toEqual({ x: 2, y: 4 });
    expect(alignBox(box(210, 500, 50, 20), targets, 6)).toEqual({ x: 0, y: 0 });
  });
  it('does not line an edge up with a middle', () => {
    expect(alignBox(box(152, 500, 31, 20), targets, 4)).toEqual({ x: 0, y: 0 });
    expect(alignEdge('x', 152, targets, 6)).toBe(152);
    expect(alignEdge('x', 197, targets, 6)).toBe(200);
  });
  it('keeps proportions, meeting the nearer edge', () => {
    // The right edge would be at 205 and the bottom at 162.
    expect(alignScale({ x: 105, y: 62 }, { x: 1, y: 1 }, { width: 50, height: 50 }, 2, targets, 6)).toBeCloseTo(98 / 50);
    expect(alignScale({ x: 300, y: 0 }, { x: -1, y: 0 }, { width: 50, height: 50 }, 1.96, targets, 6)).toBeCloseTo(2);
    expect(alignScale({ x: 0, y: 0 }, { x: 1, y: 1 }, { width: 0, height: 10 }, 1, targets, 6)).toBe(1);
  });
  it('leaves out a middle that both edges already explain', () => {
    expect(findGuides(box(100, 500, 100, 20), targets).map(guide => guide.at)).toEqual([100, 200]);
    expect(findGuides(box(120, 500, 60, 20), targets).map(guide => guide.at)).toEqual([150]);
  });
  it('draws one line through everything that agrees', () => {
    expect(findGuides(box(200, 500, 50, 20), targets)).toEqual([{ axis: 'x', at: 200, from: 100, to: 520, ids: ['a'] }]);
    const more = [...targets, { id: 'c', box: box(100, 700, 30, 10) }];
    expect(findGuides(box(100, 500, 33, 20), more)).toEqual([{ axis: 'x', at: 100, from: 100, to: 710, ids: ['a', 'c'] }]);
    expect(findGuides(box(100, 500, 33, 20), more, .05, { x: [1], y: [0, 1] })).toEqual([]);
  });
});
