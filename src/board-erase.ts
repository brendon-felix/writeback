import { inkRadius, isBlank, itemBounds, itemFrame, itemTouches, middle, rotatePoint, rotationOf, shapeOutline, type BoardItem, type BoardLine, type BoardPoint, type BoardStroke, type Bounds, type MeasureText, type Point, type Previews } from './board';
import { lineOutline } from './board-lines';

/** How far the eraser reaches around the pointer, in pixels on screen, for a chosen thickness. Even the thinnest is easy to aim. */
export const eraserRadius = (size: number) => 8 + size / 2;
/** How near its edge, in pixels on screen, the eraser spares what it meets beside a crossing. */
export const eraserEdge = 10;

type Ink = Exclude<BoardItem, { type: 'text' }>;
type Trimmed = BoardStroke | BoardLine;
/** The middle of an item's ink. `at` is how far along it each point lies, and `r` half the ink's width there. */
type Trace = { points: (Point & { r: number; at: number })[]; total: number; closed: boolean };
/** What erasing leaves of an item, and what it takes. */
export type Erasure = { kept: BoardItem[]; gone: BoardItem[] };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

function nearestOn(a: Point, b: Point, p: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return { t, distance: Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) };
}

function measure(points: (Point & { r: number })[], closed = false): Trace {
  let at = 0;
  const measured = points.map((point, i) => ({ ...point, at: at += i ? distance(points[i - 1], point) : 0 }));
  return { points: measured, total: at, closed };
}

const traces = new WeakMap<Ink, Trace>();
function traceOf(item: Ink): Trace {
  let trace = traces.get(item);
  if (!trace) {
    const r = item.size / 2, even = (points: Point[]) => points.map(({ x, y }) => ({ x, y, r }));
    if (item.type === 'stroke') trace = measure(item.points.map(([x, y, value]) => ({ x, y, r: inkRadius(item, value) })));
    else if (item.type === 'line') trace = measure(even(lineOutline(item)));
    else { const outline = even(shapeOutline(item)); trace = measure([...outline, outline[0]], true); }
    traces.set(item, trace);
  }
  return trace;
}

/** How far along `trace` another item crosses it, or ends on its ink. */
function meetings(trace: Trace, other: Trace, reach: number): number[] {
  const found: number[] = [];
  for (let i = 1; i < trace.points.length; i++) {
    const a = trace.points[i - 1], b = trace.points[i], dx = b.x - a.x, dy = b.y - a.y;
    for (let j = 1; j < other.points.length; j++) {
      const c = other.points[j - 1], d = other.points[j], ex = d.x - c.x, ey = d.y - c.y, turn = dx * ey - dy * ex;
      if (!turn) continue;
      const t = ((c.x - a.x) * ey - (c.y - a.y) * ex) / turn, u = ((c.x - a.x) * dy - (c.y - a.y) * dx) / turn;
      // Both ends count, since lines on a grid often cross exactly at a node.
      if (t >= 0 && t <= 1 && u >= 0 && u <= 1) found.push(mix(a.at, b.at, t));
    }
  }
  if (!other.closed) for (const end of [other.points[0], other.points[other.points.length - 1]]) {
    let best = Infinity, at = 0;
    for (let i = 1; i < trace.points.length; i++) {
      const a = trace.points[i - 1], b = trace.points[i], near = nearestOn(a, b, end);
      if (near.distance < best) { best = near.distance; at = mix(a.at, b.at, near.t); }
    }
    if (best <= reach) found.push(at);
  }
  return found;
}

/** Where an item comes apart, from its start to its end. Shapes stay whole. */
function cutsOf(item: Ink, items: readonly BoardItem[]): number[] {
  const trace = traceOf(item), { total } = trace;
  if (item.type === 'shape') return [0, total];
  const box = itemBounds(item), found: { at: number; reach: number }[] = [];
  for (const other of items) {
    if (other.id === item.id || other.type === 'text') continue;
    const reach = (item.size + other.size) / 2, by = itemBounds(other);
    if (by.x > box.x + box.width + reach || by.x + by.width < box.x - reach || by.y > box.y + box.height + reach || by.y + by.height < box.y - reach) continue;
    for (const at of meetings(trace, traceOf(other), reach)) found.push({ at, reach });
  }
  const cuts = [0];
  // A piece no longer than the ink is wide can't be seen or aimed at, such as where a line ends just past another.
  for (const { at, reach } of found.sort((a, b) => a.at - b.at)) if (at - cuts[cuts.length - 1] > reach && total - at > reach) cuts.push(at);
  return [...cuts, total];
}

/** The points of a trace between two distances along it, with `make` given the point before, the one after, and how far between them. */
function between<T>({ points, total }: Trace, from: number, to: number, make: (before: number, after: number, t: number) => T): T[] {
  const place = (at: number) => {
    const after = points.findIndex(point => point.at >= at), a = points[after - 1], b = points[after];
    return make(after - 1, after, (at - a.at) / (b.at - a.at));
  };
  return [
    ...(from > 0 ? [place(from)] : []),
    ...points.flatMap(({ at }, i) => (from <= 0 || at > from) && (to >= total || at < to) ? [make(i, i, 0)] : []),
    ...(to < total ? [place(to)] : []),
  ];
}

const strays = (points: readonly Point[], outline: readonly Point[]) => Math.max(...points.map(point =>
  Math.min(...outline.map((a, i) => nearestOn(a, outline[Math.min(i + 1, outline.length - 1)], point).distance))));

/** Part of a line that looks as it did. It keeps its route if that can follow the same way. */
function lineBetween(item: BoardLine, from: number, to: number, id: string): BoardLine {
  const trace = traceOf(item), { points } = trace, start = from <= 0, end = to >= trace.total;
  const { from: tied, to: tiedEnd, ...rest } = item;
  const make = (route: BoardLine['route'], nodes: Point[]): BoardLine => ({ ...rest, id, route, nodes, tail: item.tail && start, head: item.head && end,
    ...(tied && start ? { from: tied } : {}), ...(tiedEnd && end ? { to: tiedEnd } : {}) });
  const slice = (from: number, to: number) => between(trace, from, to, (i, j, t): Point => ({ x: mix(points[i].x, points[j].x, t), y: mix(points[i].y, points[j].y, t) }));
  const path = slice(from, to), straight = make('straight', path);
  const follows = (line: BoardLine) => { const outline = lineOutline(line); return strays(path, outline) <= .5 && strays(outline, path) <= .5; };
  if (item.route === 'elbow') { const elbow = make('elbow', path); return follows(elbow) ? elbow : straight; }
  if (item.route === 'curve') {
    // Keep its own nodes, and add more only where the curve would swing away from where it was.
    const inside = points.filter(({ at }) => at > from && at < to);
    const stops = [from, ...inside.filter(point => item.nodes.some(node => distance(node, point) < 1e-3)).map(({ at }) => at), to];
    while (stops.length <= 24) {
      const curve = make('curve', stops.map((at, i) => i === stops.length - 1 ? path[path.length - 1] : slice(at, trace.total)[0]));
      if (follows(curve)) return curve;
      const outline = lineOutline(curve);
      let worst = (from + to) / 2, most = -1;
      for (const point of inside) { const stray = strays([point], outline); if (stray > most) { most = stray; worst = point.at; } }
      const next = stops.findIndex((at, i) => i > 0 && at >= worst);
      stops.splice(next, 0, (stops[next - 1] + stops[next]) / 2);
    }
  }
  return straight;
}

function partOf(item: Trimmed, from: number, to: number, id: string): Trimmed {
  if (item.type === 'line') return lineBetween(item, from, to, id);
  const { points } = item;
  return { ...item, id, points: between(traceOf(item), from, to, (i, j, t) => points[i].map((value, k) => mix(value, points[j][k], t)) as BoardPoint) };
}

/** One pass of the eraser over a board. Lines and strokes come apart where they met other marks when it began. */
export class Eraser {
  private readonly cuts = new Map<string, number[]>();
  private readonly hit = new Map<string, Set<number>>();
  private readonly frames = new Map<string, Bounds>();
  /** What the pass has done so far, by item. */
  erased: ReadonlyMap<string, Erasure> = new Map();

  constructor(private readonly items: readonly BoardItem[], private readonly measure?: MeasureText, private readonly previews?: Previews) {}

  /**
   * Erase along a straight sweep everything within `reach` of it. Ink goes before the text or
   * fill it lies on, and a piece met only beside a crossing stays if another is closer,
   * unless it is further in than `edge`, as it can be with a large eraser.
   */
  sweep(from: Point, to: Point, reach: number, edge = reach) {
    const near = this.items.flatMap(item => {
      const outlined = item.type === 'shape' && item.filled ? { ...item, filled: false } : item;
      if (item.type === 'text' || !itemTouches(outlined, from, to, reach)) return [];
      let cuts = this.cuts.get(item.id);
      if (!cuts) this.cuts.set(item.id, cuts = cutsOf(item, this.items));
      return [{ item, cuts, trace: traceOf(item) }];
    });
    const changed = new Set<BoardItem>(), steps = Math.max(1, Math.ceil(distance(from, to) / (reach / 4)));
    const take = (item: BoardItem, piece = 0) => {
      let hit = this.hit.get(item.id);
      if (!hit) this.hit.set(item.id, hit = new Set());
      if (!hit.has(piece)) { hit.add(piece); changed.add(item); }
    };
    for (let step = 0; step <= steps; step++) {
      const p = { x: mix(from.x, to.x, step / steps), y: mix(from.y, to.y, step / steps) };
      const found: { item: Ink; piece: number; gap: number; beside: boolean }[] = [];
      for (const { item, cuts, trace: { points } } of near) {
        const pieces = new Map<number, { gap: number; at: number }>();
        for (let i = 0; i < points.length; i++) {
          const a = points[i], b = points[Math.min(i + 1, points.length - 1)], { t, distance } = nearestOn(a, b, p), gap = distance - Math.max(a.r, b.r);
          if (gap > reach) continue;
          const at = mix(a.at, b.at, t), next = cuts.findIndex((cut, i) => i > 0 && at <= cut), piece = (next < 0 ? cuts.length - 1 : next) - 1;
          if (gap < (pieces.get(piece)?.gap ?? Infinity)) pieces.set(piece, { gap, at });
        }
        for (const [piece, { gap, at }] of pieces) found.push({ item, piece, gap, beside: cuts.slice(1, -1).some(cut => Math.abs(cut - at) <= reach + item.size) });
      }
      if (found.length) {
        const closest = found.reduce((a, b) => b.gap < a.gap ? b : a);
        for (const each of found) if (each === closest || !each.beside || reach > edge && each.gap < reach - edge) take(each.item, each.piece);
        continue;
      }
      const under = this.items.filter(item => item.type === 'text' && this.covers(item, p, reach)).at(-1)
        ?? this.items.filter(item => item.type === 'shape' && item.filled && itemTouches(item, p, p, 0)).at(-1);
      if (under) take(under);
    }
    if (changed.size) this.erased = new Map([...this.erased, ...[...changed].map((item): [string, Erasure] => [item.id, this.split(item)])]);
  }

  /** Whether the eraser touches the box that text or an embed is laid out in. */
  private covers(item: BoardItem, p: Point, reach: number) {
    if (isBlank(item)) return false;
    let box = this.frames.get(item.id);
    if (!box) this.frames.set(item.id, box = itemFrame(item, this.measure, this.previews));
    const { x, y } = rotatePoint(p, middle(box), -rotationOf(item));
    return Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height)) <= reach;
  }

  private split(item: BoardItem): Erasure {
    if (item.type === 'text' || item.type === 'shape') return { kept: [], gone: [item] };
    const cuts = this.cuts.get(item.id)!, hit = this.hit.get(item.id)!, pieces = cuts.length - 1;
    if (hit.size === pieces) return { kept: [], gone: [item] };
    const kept: BoardItem[] = [], gone: BoardItem[] = [];
    for (let i = 0, start = 0; i < pieces; i++) {
      if (i + 1 < pieces && hit.has(i) === hit.has(i + 1)) continue;
      const list = hit.has(i) ? gone : kept;
      list.push(partOf(item, cuts[start], cuts[i + 1], list === kept && !kept.length ? item.id : crypto.randomUUID()));
      start = i + 1;
    }
    return { kept, gone };
  }

  /** The board as the pass leaves it. */
  result(): BoardItem[] {
    return this.items.flatMap(item => this.erased.get(item.id)?.kept ?? [item]);
  }
}
