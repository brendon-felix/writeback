import { describe, expect, it } from 'vitest';
import type { BoardItem, BoardLine, BoardShape, BoardStroke } from './board';
import { Eraser, eraserRadius } from './board-erase';
import { lineOutline } from './board-lines';

const line = (id: string, nodes: [number, number][], more: Partial<BoardLine> = {}): BoardLine =>
  ({ id, type: 'line', route: 'straight', color: 'ink', size: 4, nodes: nodes.map(([x, y]) => ({ x, y })), tail: false, head: false, ...more });
const stroke = (id: string, points: [number, number, number][]): BoardStroke => ({ id, type: 'stroke', color: 'ink', size: 4, pressure: true, points });
const box: BoardShape = { id: 'box', type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 40, y: -20, width: 20, height: 40 };
const erase = (items: BoardItem[], ...at: [number, number][]) => {
  const eraser = new Eraser(items);
  at.forEach(([x, y], i) => { const [px, py] = at[Math.max(0, i - 1)]; eraser.sweep({ x: px, y: py }, { x, y }, 8); });
  return eraser.result();
};
const ends = (item: BoardItem) => item.type === 'line' ? [item.nodes[0], item.nodes.at(-1)!].map(({ x, y }) => [x, y]) : item.type === 'stroke' ? [item.points[0], item.points.at(-1)!].map(([x, y]) => [x, y]) : [];
const across = line('a', [[0, 0], [100, 0]]), down = line('b', [[50, -50], [50, 50]]);

describe('erasing', () => {
  it('removes a line that touches nothing', () => {
    expect(erase([across, line('b', [[0, 40], [100, 40]])], [20, 0]).map(item => item.id)).toEqual(['b']);
  });
  it('trims any of the four parts of two crossing lines', () => {
    for (const [at, id, left] of [[[20, 0], 'a', [[50, 0], [100, 0]]], [[80, 0], 'a', [[0, 0], [50, 0]]], [[50, -30], 'b', [[50, 0], [50, 50]]], [[50, 30], 'b', [[50, -50], [50, 0]]]] as const) {
      const items = erase([across, down], [at[0], at[1]]);
      expect(items).toHaveLength(2);
      expect(ends(items.find(item => item.id === id)!)).toEqual(left);
      expect(items).toContain(id === 'a' ? down : across);
    }
  });
  it('takes only the closest part beside a crossing', () => {
    const items = erase([across, down], [45, 1]);
    expect(ends(items[0])).toEqual([[50, 0], [100, 0]]);
    expect(items[1]).toBe(down);
  });
  it('leaves two lines when the middle goes, and none when every part does', () => {
    const items = [across, line('b', [[30, -50], [30, 50]]), line('c', [[70, -50], [70, 50]])];
    const left = erase(items, [50, 0]);
    expect(left.slice(0, 2).map(ends)).toEqual([[[0, 0], [30, 0]], [[70, 0], [100, 0]]]);
    expect(left[0].id).toBe('a');
    expect(new Set(left.map(item => item.id)).size).toBe(4);
    const eraser = new Eraser(items);
    for (const x of [10, 50, 90]) eraser.sweep({ x, y: 0 }, { x, y: 0 }, 8);
    expect(eraser.result()).toEqual(items.slice(1));
    expect(eraser.erased.get('a')).toEqual({ kept: [], gone: [across] });
  });
  it('trims pen strokes, keeping their pressure', () => {
    const [left] = erase([stroke('a', [[0, 0, .2], [40, 0, .4], [60, 0, .8], [100, 0, 1]]), down], [80, 0]) as BoardStroke[];
    expect(left.points.slice(0, 2)).toEqual([[0, 0, .2], [40, 0, .4]]);
    expect(left.points[2][0]).toBeCloseTo(50);
    expect(left.points[2][2]).toBeCloseTo(.6);
  });
  it('cuts where a line ends on another, but not the line that ends there', () => {
    const stem = line('b', [[50, 3], [50, 50]]);
    expect(ends(erase([across, stem], [20, 0])[0])).toEqual([[50, 0], [100, 0]]);
    expect(erase([across, stem], [50, 30])).toEqual([across]);
    expect(erase([across, line('b', [[50, -3], [50, 50]])], [50, 30])).toEqual([across]);
  });
  it('trims lines at shapes, and removes shapes whole', () => {
    expect(erase([across, box], [50, 0]).slice(0, 2).map(ends)).toEqual([[[0, 0], [40, 0]], [[60, 0], [100, 0]]]);
    expect(erase([across, box], [40, -15])).toEqual([across]);
  });
  it('keeps an arrowhead and an attachment only on the end that had them', () => {
    const arrow = line('a', [[0, 0], [100, 0]], { head: true, to: { id: 'box', side: 'left', at: .5 } });
    const [first] = erase([arrow, down], [80, 0]) as BoardLine[], [last] = erase([arrow, down], [20, 0]) as BoardLine[];
    expect([first.head, first.to]).toEqual([false, undefined]);
    expect([last.head, last.to]).toEqual([true, arrow.to]);
  });
  it('leaves the rest of an elbow or curve where it was', () => {
    for (const route of ['elbow', 'curve'] as const) for (const nodes of [[[0, 0], [100, 60]], [[0, 0], [60, 90], [140, -20], [200, 40]]] as [number, number][][]) {
      const whole = line('a', nodes, { route }), old = lineOutline(whole);
      const [left] = erase([whole, line('b', [[30, -90], [30, 150]])], [0, 0]) as BoardLine[];
      expect(left.route).toBe(route);
      expect(left.nodes.length).toBeLessThan(20);
      expect(left.nodes[0].x).toBeCloseTo(30);
      for (const p of lineOutline(left)) expect(Math.min(...old.slice(1).map((b, i) => {
        const a = old[i], dx = b.x - a.x, dy = b.y - a.y, t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy)));
        return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
      }))).toBeLessThan(.6);
    }
  });
  it('leaves the rest of dotted ink dotted', () => {
    const pen: BoardStroke = { ...stroke('a', [[0, 0, .5], [100, 0, .5]]), pattern: 'dotted' };
    for (const item of [pen, ...(['straight', 'elbow', 'curve'] as const).map(route => line('a', [[0, 0], [100, 0]], { route, pattern: 'dotted' }))]) {
      const [left] = erase([item, down], [80, 0]);
      expect(left).toMatchObject({ pattern: 'dotted' });
      expect(ends(left)[1][0]).toBeCloseTo(50);
    }
  });
  it('erases a dot', () => {
    expect(erase([stroke('a', [[10, 10, .5]])], [0, 10], [20, 10])).toEqual([]);
  });
});

describe('erasing anything', () => {
  const words = (more = {}): BoardItem => ({ id: 'words', type: 'text', color: 'ink', size: 20, x: 0, y: 0, width: 200, text: 'Words', ...more });
  it('takes text whole, within its radius', () => {
    expect(erase([words()], [100, 34])).toEqual([]);
    expect(erase([words()], [100, 40])).toHaveLength(1);
  });
  it('follows rotated text', () => {
    expect(erase([words({ rotation: 90 })], [100, 90])).toEqual([]);
    expect(erase([words({ rotation: 90 })], [20, 13])).toHaveLength(1);
  });
  it('takes ink before the text or fill under it', () => {
    const over = line('over', [[0, 13], [200, 13]]);
    expect(erase([words(), over], [100, 13]).map(item => item.id)).toEqual(['words']);
    const filled: BoardShape = { ...box, filled: true, x: 0, y: -50, width: 100, height: 100 };
    expect(erase([filled, across], [50, 0]).map(item => item.id)).toEqual(['box']);
    expect(erase([filled], [50, 0])).toEqual([]);
  });
  it('takes every separate mark inside its radius', () => {
    expect(erase([across, line('b', [[0, 6], [100, 6]])], [50, 3])).toEqual([]);
  });
});

describe('a larger eraser', () => {
  it('grows with the thickness', () => {
    expect([1, 4, 96].map(eraserRadius)).toEqual([8.5, 10, 56]);
  });
  it('takes what is well inside it at a crossing, and trims with its edge', () => {
    const left = (x: number, y: number) => {
      const eraser = new Eraser([across, down]);
      eraser.sweep({ x, y }, { x, y }, 40, 10);
      return eraser.result().map(ends);
    };
    expect(left(35, 0)).not.toContainEqual([[50, -50], [50, 50]]);
    expect(left(15, 0)).toEqual([[[50, 0], [100, 0]], [[50, -50], [50, 50]]]);
  });
});
