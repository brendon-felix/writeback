import { describe, expect, it } from 'vitest';
import { shapeKinds, sides, type Anchor, type BoardLine, type Point, type Side } from './board';
import { anchorPoint, headPath, lineInside, lineMiddles, lineOutline, linePath, lineTouches, nearestAnchor } from './board-lines';

const line = (route: BoardLine['route'], nodes: [number, number][], more: Partial<BoardLine> = {}): BoardLine =>
  ({ id: 'l', type: 'line', route, color: 'ink', size: 4, nodes: nodes.map(([x, y]) => ({ x, y })), tail: false, head: false, ...more });
const anchor = (side: Side): Anchor => ({ id: 'a', side, at: .5 });
const normals = { top: [0, -1], right: [1, 0], bottom: [0, 1], left: [-1, 0] } as const;
const numbers = (path: string) => (path.match(/-?[\d.]+/g) ?? []).map(Number);
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);
const near = (outline: Point[], p: Point, by = .1) => outline.some((a, i) => {
  const b = outline[Math.min(i + 1, outline.length - 1)], dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return gap(p, { x: a.x + t * dx, y: a.y + t * dy }) <= by;
});
/** The cosine between a side's outward normal and the way from a to b. */
const facing = (side: Side, a: Point, b: Point) => (normals[side][0] * (b.x - a.x) + normals[side][1] * (b.y - a.y)) / gap(a, b);
const randoms = (seed: number) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;

describe('line routes', () => {
  it('draws straight lines through every node', () => {
    expect(linePath(line('straight', [[0, 0], [10.04, 20], [30, 5]]))).toBe('M0 0L10 20L30 5');
  });
  it('balances an elbow along its longer axis', () => {
    expect(linePath(line('elbow', [[0, 0], [100, 40]]))).toBe('M0 0L50 0L50 40L100 40');
    expect(linePath(line('elbow', [[0, 0], [40, 100]]))).toBe('M0 0L0 50L40 50L40 100');
    expect(linePath(line('elbow', [[0, 0], [50, 0], [100, 0]]))).toBe('M0 0L100 0');
  });
  it('keeps going the same way through an interior elbow node', () => {
    const outline = lineOutline(line('elbow', [[0, 0], [100, 50], [200, 0]]));
    expect(near(outline, { x: 100, y: 50 })).toBe(true);
    for (let i = 2; i < outline.length; i++) {
      const [a, b, c] = outline.slice(i - 2);
      expect((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)).toBe(0);
    }
  });
  it('makes only right-angled elbows, whatever the nodes', () => {
    const next = randoms(7);
    for (let n = 0; n < 2000; n++) {
      const count = 2 + Math.floor(next() * 4), range = n % 3 ? 400 : 30;
      const nodes = Array.from({ length: count }, (): [number, number] => [next() * range, next() * range]);
      const from = sides[Math.floor(next() * 5)], to = sides[Math.floor(next() * 5)];
      const item = line('elbow', nodes, { ...(from && { from: anchor(from) }), ...(to && { to: anchor(to) }) });
      const outline = lineOutline(item);
      for (let i = 1; i < outline.length; i++) {
        const [a, b, c] = outline.slice(i - 1);
        expect((a.x === b.x) !== (a.y === b.y)).toBe(true);
        if (c) expect((b.x - a.x) * (c.x - b.x) + (b.y - a.y) * (c.y - b.y)).toBeCloseTo(0);
      }
      for (const node of item.nodes) expect(near(outline, node)).toBe(true);
      if (from) expect(facing(from, outline[0], outline[1])).toBe(1);
      if (to) expect(facing(to, outline.at(-1)!, outline.at(-2)!)).toBe(1);
    }
  });
  it('leaves and arrives square to every pair of attached sides', () => {
    for (const from of sides) for (const to of sides) for (const end of [[200, 90], [-200, 0], [0, 200], [15, -10]] as [number, number][]) {
      const ends = { from: anchor(from), to: anchor(to) };
      const elbow = lineOutline(line('elbow', [[0, 0], end], ends));
      expect(facing(from, elbow[0], elbow[1])).toBe(1);
      expect(facing(to, elbow.at(-1)!, elbow.at(-2)!)).toBe(1);
      const [x, y, cx, cy, dx, dy, ex, ey] = numbers(linePath(line('curve', [[0, 0], end], ends)));
      expect(facing(from, { x, y }, { x: cx, y: cy })).toBeCloseTo(1);
      expect(facing(to, { x: ex, y: ey }, { x: dx, y: dy })).toBeCloseTo(1);
    }
  });
  it('curves through every node without overshooting uneven ones', () => {
    expect(linePath(line('curve', [[0, 0], [100, 40]]))).toBe('M0 0C50 0 50 40 100 40');
    const item = line('curve', [[0, 0], [300, 10], [310, 20], [320, 300]]);
    const outline = lineOutline(item);
    for (const node of item.nodes) expect(Math.min(...outline.map(p => gap(p, node)))).toBeLessThan(1e-6);
    expect(Math.max(...outline.map(p => p.x))).toBeLessThan(335);
    expect(Math.min(...outline.map(p => p.y))).toBeGreaterThan(-15);
  });
  it('gives the point halfway along between nodes', () => {
    expect(lineMiddles(line('straight', [[0, 0], [10, 0], [10, 20]]))).toEqual([{ x: 5, y: 0 }, { x: 10, y: 10 }]);
    expect(lineMiddles(line('elbow', [[0, 0], [100, 40]]))).toEqual([{ x: 50, y: 20 }]);
    const [middle] = lineMiddles(line('curve', [[0, 0], [100, 40]]));
    expect(gap(middle, { x: 50, y: 20 })).toBeLessThan(.01);
  });
});

describe('arrowheads', () => {
  it('points along each end that has one', () => {
    expect(headPath(line('straight', [[0, 0], [100, 0]]))).toBe('');
    const [ax, ay, x, y, bx, by] = numbers(headPath(line('straight', [[0, 0], [100, 0]], { head: true })));
    expect([x, y]).toEqual([100, 0]);
    expect(ax).toBe(bx);
    expect(ax).toBeLessThan(100);
    expect(ay).toBe(-by);
    expect(gap({ x: ax, y: ay }, { x, y })).toBeCloseTo(16, 0);
    expect(headPath(line('straight', [[0, 0], [100, 0]], { head: true, tail: true })).match(/M/g)).toHaveLength(2);
  });
  it('shrinks on short lines and follows a curve', () => {
    const [ax, ay] = numbers(headPath(line('straight', [[0, 0], [10, 0]], { head: true })));
    expect(gap({ x: ax, y: ay }, { x: 10, y: 0 })).toBeCloseTo(5, 0);
    const [px, py, x, y, qx, qy] = numbers(headPath(line('curve', [[0, 0], [100, 300]], { head: true, to: anchor('left') })));
    expect([x, y]).toEqual([100, 300]);
    expect((px + qx) / 2).toBeLessThan(90);
    expect(Math.abs((py + qy) / 2 - 300)).toBeLessThan(5);
  });
});

describe('finding lines', () => {
  const item = line('elbow', [[0, 0], [100, 40]]);
  it('touches the ink, even in one fast sweep', () => {
    expect(lineTouches(item, { x: 20, y: 5 }, { x: 20, y: 5 }, 3)).toBe(true);
    expect(lineTouches(item, { x: 20, y: 6 }, { x: 20, y: 6 }, 3)).toBe(false);
    expect(lineTouches(item, { x: 20, y: -900 }, { x: 21, y: 900 }, 1)).toBe(true);
    expect(lineTouches(item, { x: 0, y: 40 }, { x: 40, y: 40 }, 1)).toBe(false);
  });
  it('is inside a box that it only crosses', () => {
    expect(lineInside(item, { x: 20, y: -5, width: 5, height: 10 })).toBe(true);
    expect(lineInside(item, { x: 0, y: 10, width: 40, height: 30 })).toBe(false);
  });
});

describe('anchors', () => {
  const box = { x: 0, y: 0, width: 100, height: 60 };
  it('lie on the outline of each shape', () => {
    const at = (kind: typeof shapeKinds[number], side: Side, at: number) => { const { x, y } = anchorPoint(box, kind, { side, at }); return [x, y]; };
    for (const kind of ['rectangle', 'rounded', 'ellipse', 'diamond'] as const) expect(sides.map(side => at(kind, side, .5))).toEqual([[50, 0], [100, 30], [50, 60], [0, 30]]);
    expect(sides.map(side => at('triangle', side, .5))).toEqual([[50, 0], [75, 30], [50, 60], [25, 30]]);
    expect(at('rectangle', 'top', .25)).toEqual([25, 0]);
    expect(at('rounded', 'top', 0)).toEqual([15, 0]);
    expect(at('diamond', 'right', .25)).toEqual([75, 15]);
    expect(at('triangle', 'top', .25)).toEqual([25, 30]);
    for (const side of sides) {
      const [x, y] = at('ellipse', side, .2);
      expect(((x - 50) / 50) ** 2 + ((y - 30) / 30) ** 2).toBeCloseTo(1);
    }
  });
  it('are the closest places on the outline', () => {
    const next = randoms(3);
    for (const kind of shapeKinds) {
      const outline = sides.flatMap(side => Array.from({ length: 401 }, (_, i) => anchorPoint(box, kind, { side, at: i / 400 })));
      for (let n = 0; n < 60; n++) {
        const p = { x: next() * 200 - 50, y: next() * 160 - 50 }, found = nearestAnchor(box, kind, p);
        expect(found.distance).toBeCloseTo(gap(p, found.point), 4);
        expect(anchorPoint(box, kind, found)).toEqual(found.point);
        expect(Math.abs(found.distance - Math.min(...outline.map(q => gap(p, q))))).toBeLessThan(.5);
      }
    }
  });
  it('snap to the middle of a side only when near it', () => {
    expect(nearestAnchor(box, 'rectangle', { x: 56, y: -10 }, 8)).toEqual({ side: 'top', at: .5, point: { x: 50, y: 0 }, distance: 10 });
    expect(nearestAnchor(box, 'rectangle', { x: 60, y: -10 }, 8)).toMatchObject({ side: 'top', at: .6 });
    expect(nearestAnchor(box, 'rectangle', { x: 56, y: 5 })).toMatchObject({ side: 'top', at: .56, distance: 5 });
  });
});

it('never gives NaN for degenerate input', () => {
  for (const route of ['straight', 'elbow', 'curve'] as const) for (const nodes of [[], [[5, 5]], [[5, 5], [5, 5]], [[5, 5], [5, 5], [9, 5], [9, 5]], [[0, 0], [9, 0], [0, 0]]] as [number, number][][]) {
    for (const ends of [{}, { from: anchor('top'), to: anchor('top') }]) {
      const item = line(route, nodes, { head: true, tail: true, ...ends });
      expect(linePath(item) + headPath(item) + JSON.stringify([lineOutline(item), lineMiddles(item)])).not.toMatch(/NaN|null|undefined|Infinity/);
      expect(lineMiddles(item)).toHaveLength(Math.max(0, nodes.length - 1));
    }
  }
  for (const kind of shapeKinds) for (const [width, height] of [[0, 0], [0, 40], [40, 0]]) {
    const box = { x: 1, y: 2, width, height };
    expect(Object.values(nearestAnchor(box, kind, { x: 1, y: 2 }, 5).point).every(Number.isFinite)).toBe(true);
    for (const side of sides) expect(Object.values(anchorPoint(box, kind, { side, at: 0 })).every(Number.isFinite)).toBe(true);
  }
});
