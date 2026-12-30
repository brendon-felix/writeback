import { outlineMarks } from './board-dots';
import { middle, rotatePoint, type Anchor, type BoardLine, type Bounds, type Point, type ShapeKind, type Side } from './board';

type Geometry = { path: string; heads: string; outline: Point[]; middles: Point[] };
/** 1 is right, -1 left, 2 down and -2 up, so negating one turns it around. */
type Way = number;

const stub = 20;
const bendCost = 30;
const backCost = 1e6;
const curveSteps = 24;
const barbSpread = 28 * Math.PI / 180;
const outward: Record<Side, Way> = { top: -2, right: 1, bottom: 2, left: -1 };
const clockwise: Way[] = [-2, 1, 2, -1];

const round = (value: number) => Math.round(value * 10) / 10;
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));
const between = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const same = (a: Point, b: Point) => distance(a, b) < 1e-3;
const write = ({ x, y }: Point) => `${round(x)} ${round(y)}`;
const lengthOf = (points: Point[]) => points.reduce((sum, point, i) => i ? sum + distance(points[i - 1], point) : 0, 0);

const step = (from: Point, way: Way, by: number): Point =>
  Math.abs(way) === 1 ? { x: from.x + way * by, y: from.y } : { x: from.x, y: from.y + way / 2 * by };
const wayTo = (a: Point, b: Point): Way => a.x !== b.x ? Math.sign(b.x - a.x) : 2 * Math.sign(b.y - a.y);
/** How far b lies from a in one direction, negative if it is behind. */
const ahead = (a: Point, way: Way, b: Point) => Math.abs(way) === 1 ? (b.x - a.x) * way : (b.y - a.y) * way / 2;
const mainWay = (a: Point, b: Point): Way => Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? Math.sign(b.x - a.x) : 2 * Math.sign(b.y - a.y);

function along(points: Point[], length: number): Point {
  for (let i = 1; i < points.length; i++) {
    const part = distance(points[i - 1], points[i]);
    if (part && length <= part) return between(points[i - 1], points[i], length / part);
    length -= part;
  }
  return points[points.length - 1];
}

/** The way out of an anchor, to the nearest right angle if its item is rotated. */
const wayOut = ({ side, turn = 0 }: Anchor): Way => clockwise[(clockwise.indexOf(outward[side]) + Math.round(turn / 90)) % 4];

// The ways out of the first and last node, or 0 where the route is free to choose.
// A lone pair also leaves its free ends along the longer axis, which balances it.
function endWays(line: BoardLine, nodes: Point[]): [Way, Way] {
  const last = nodes[nodes.length - 1], lone = nodes.length === 2;
  return [
    line.from ? wayOut(line.from) : lone ? mainWay(nodes[0], last) : 0,
    line.to ? wayOut(line.to) : lone ? mainWay(last, nodes[0]) : 0,
  ];
}

function stubEnd(a: Point, way: Way, b: Point, other: Way): Point {
  if (!way) return a;
  const room = ahead(a, way, b);
  return step(a, way, room > 0 ? Math.min(stub, other === -way ? room / 2 : room) : stub);
}

const turnCost = (from: Way, to: Way) => !from || from === to ? 0 : from === -to ? backCost : bendCost;

function elbowChoices(a: Point, b: Point, out: Way, into: Way): Point[][] {
  const p = stubEnd(a, out, b, into), q = stubEnd(b, into, a, out);
  const places = (u: number, v: number) => [(u + v) / 2, u, v, Math.min(u, v) - stub, Math.max(u, v) + stub];
  const rows = places(p.y, q.y);
  // The balanced routes come first, since the earliest wins a tie.
  return places(p.x, q.x).flatMap((x, i) => [
    [a, p, { x, y: p.y }, { x, y: q.y }, q, b],
    [a, p, { x: p.x, y: rows[i] }, { x: q.x, y: rows[i] }, q, b],
  ]).map(points => points.filter((point, i) => !i || point.x !== points[i - 1].x || point.y !== points[i - 1].y));
}

// Keep the cheapest route for each direction of arrival, so a later node can still influence an earlier bend.
function elbowLegs(nodes: Point[], [out, into]: [Way, Way]): Point[][] {
  type Trail = { cost: number; way: Way; legs: Point[][] };
  let trails: Trail[] = [{ cost: 0, way: 0, legs: [] }];
  for (let i = 1; i < nodes.length; i++) {
    const best = new Map<Way, Trail>();
    for (const points of elbowChoices(nodes[i - 1], nodes[i], i === 1 ? out : 0, i === nodes.length - 1 ? into : 0)) {
      const ways = points.slice(1).map((point, j) => wayTo(points[j], point));
      const own = lengthOf(points) + ways.reduce((sum, way, j) => sum + turnCost(j ? ways[j - 1] : 0, way), 0);
      const way = ways[ways.length - 1];
      for (const trail of trails) {
        const cost = trail.cost + own + turnCost(trail.way, ways[0]);
        if (cost < (best.get(way)?.cost ?? Infinity) - 1e-6) best.set(way, { cost, way, legs: [...trail.legs, points] });
      }
    }
    trails = [...best.values()];
  }
  return trails.reduce((a, b) => b.cost < a.cost ? b : a).legs;
}

function endControl(a: Point, way: Way, b: Point, anchor?: Anchor): Point {
  const none = { x: 0, y: 0 };
  // Unlike an elbow, a curve can leave a rotated edge squarely.
  const aim = anchor ? rotatePoint(step(none, outward[anchor.side], 1), none, anchor.turn ?? 0) : step(none, way, 1);
  const room = (b.x - a.x) * aim.x + (b.y - a.y) * aim.y, go = (by: number) => ({ x: a.x + aim.x * by, y: a.y + aim.y * by });
  if (!anchor) return go(room / 2);
  // Handles longer than a small gap would make the curve loop.
  return go(clamp(distance(a, b) / 2, room > 0 ? Math.min(stub, room) : stub, 160));
}

/** The two control points between each pair of nodes. */
function curveControls(line: BoardLine, nodes: Point[]): [Point, Point][] {
  const [out, into] = endWays(line, nodes), last = nodes.length - 1;
  // Centripetal tangents: spacing by the root of the length keeps a long part from swinging wide of a short neighbour.
  const slopes = nodes.map((node, i): Point => {
    if (!i || i === last) return { x: 0, y: 0 };
    const before = nodes[i - 1], after = nodes[i + 1], d = Math.sqrt(distance(before, node)), e = Math.sqrt(distance(node, after));
    const slope = (key: 'x' | 'y') => ((node[key] - before[key]) / d * e + (after[key] - node[key]) / e * d) / (d + e);
    return { x: slope('x'), y: slope('y') };
  });
  return nodes.slice(1).map((b, i) => {
    const a = nodes[i], third = Math.sqrt(distance(a, b)) / 3;
    let c = i ? { x: a.x + slopes[i].x * third, y: a.y + slopes[i].y * third } : out ? endControl(a, out, b, line.from) : undefined;
    const d = i + 1 < last ? { x: b.x - slopes[i + 1].x * third, y: b.y - slopes[i + 1].y * third }
      : into ? endControl(b, into, a, line.to) : between(b, c!, .5);
    c ??= between(a, d, .5);
    return [c, d];
  });
}

const cubic = (a: Point, c: Point, d: Point, b: Point, t: number): Point => {
  const s = 1 - t, at = (key: 'x' | 'y') => s * s * s * a[key] + 3 * s * s * t * c[key] + 3 * s * t * t * d[key] + t * t * t * b[key];
  return { x: at('x'), y: at('y') };
};

/** Drops repeated points and, for elbows, those partway along a straight run. */
function tidy(points: Point[], elbow: boolean): Point[] {
  const kept: Point[] = [];
  for (const point of points) {
    const last = kept[kept.length - 1], before = kept[kept.length - 2];
    if (last && last.x === point.x && last.y === point.y) continue;
    if (elbow && before && wayTo(before, last) === wayTo(last, point)) kept.pop();
    kept.push(point);
  }
  return kept;
}

function writeHeads(line: BoardLine, outline: Point[]): string {
  const total = lengthOf(outline), length = Math.min(8 + 2 * line.size, total / 2);
  if (!length) return '';
  const chevron = (points: Point[]) => {
    const tip = points[0];
    let back = line.route === 'curve' ? along(points, length) : points[1];
    if (same(tip, back)) back = points[1];
    const angle = Math.atan2(back.y - tip.y, back.x - tip.x);
    const barb = (turn: number) => write({ x: tip.x + length * Math.cos(angle + turn), y: tip.y + length * Math.sin(angle + turn) });
    return `M${barb(-barbSpread)}L${write(tip)}L${barb(barbSpread)}`;
  };
  return (line.tail ? chevron(outline) : '') + (line.head ? chevron([...outline].reverse()) : '');
}

function derive(line: BoardLine): Geometry {
  if (!line.nodes.length) return { path: '', heads: '', outline: [], middles: [] };
  // Anchors a hair out of line would otherwise put a tiny bend in an elbow.
  const all = line.route === 'elbow' ? line.nodes.map(({ x, y }) => ({ x: round(x), y: round(y) })) : line.nodes;
  const nodes = all.filter((node, i) => !i || !same(all[i - 1], node));
  let path = '', legs: Point[][] = [];
  if (nodes.length > 1) {
    if (line.route === 'curve') {
      const controls = curveControls(line, nodes);
      path = `M${write(nodes[0])}${controls.map(([c, d], i) => `C${write(c)} ${write(d)} ${write(nodes[i + 1])}`).join('')}`;
      legs = controls.map(([c, d], i) => Array.from({ length: curveSteps + 1 }, (_, n) => cubic(nodes[i], c, d, nodes[i + 1], n / curveSteps)));
    } else legs = line.route === 'elbow' ? elbowLegs(nodes, endWays(line, nodes)) : nodes.slice(1).map((node, i) => [nodes[i], node]);
  }
  const outline = legs.length ? tidy(legs.flat(), line.route === 'elbow') : [nodes[0]];
  // A line without length is still drawn as a dot by its round caps.
  path ||= `M${outline.map(write).join('L')}${outline.length === 1 ? `L${write(outline[0])}` : ''}`;
  if (line.pattern) path = outlineMarks(line.pattern, outline, line.size, line.route !== 'curve');
  let leg = 0;
  const middles = all.slice(1).map((node, i) => {
    if (same(all[i], node)) return node;
    const points = legs[leg++];
    return along(points, lengthOf(points) / 2);
  });
  return { path, heads: writeHeads(line, outline), outline, middles };
}

const known = new WeakMap<BoardLine, Geometry>();
function geometry(line: BoardLine): Geometry {
  let found = known.get(line);
  if (!found) known.set(line, found = derive(line));
  return found;
}

/** The line without its arrowheads, to be stroked with round caps. */
export const linePath = (line: BoardLine): string => geometry(line).path;
/** Open arrowheads, to be stroked like the line itself. */
export const headPath = (line: BoardLine): string => geometry(line).heads;
export const lineOutline = (line: BoardLine): Point[] => geometry(line).outline;
/** The point halfway along the line between each node and the next. */
export const lineMiddles = (line: BoardLine): Point[] => geometry(line).middles;

function nearestOn(a: Point, b: Point, p: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return { t, distance: distance(p, between(a, b, t)) };
}

const turn = (a: Point, b: Point, c: Point) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
const crosses = (a: Point, b: Point, c: Point, d: Point) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;

/** Whether the line's ink comes within `reach` of the straight sweep from a to b. */
export function lineTouches(line: BoardLine, a: Point, b: Point, reach: number): boolean {
  const limit = reach + line.size / 2, outline = lineOutline(line);
  return outline.some((p, i) => {
    const q = outline[Math.min(i + 1, outline.length - 1)];
    return crosses(a, b, p, q) || Math.min(nearestOn(p, q, a).distance, nearestOn(p, q, b).distance, nearestOn(a, b, p).distance, nearestOn(a, b, q).distance) <= limit;
  });
}

/** Whether any of the line is inside a rectangle, including a part that only crosses it. */
export function lineInside(line: BoardLine, box: Bounds): boolean {
  const outline = lineOutline(line);
  return outline.some((p, i) => {
    const q = outline[Math.min(i + 1, outline.length - 1)];
    let from = 0, to = 1;
    for (const [start, delta, low, high] of [[p.x, q.x - p.x, box.x, box.x + box.width], [p.y, q.y - p.y, box.y, box.y + box.height]]) {
      if (!delta) { if (start < low || start > high) return false; continue; }
      const a = (low - start) / delta, b = (high - start) / delta;
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    }
    return from <= to;
  });
}

const cornerOf = (box: Bounds, kind: ShapeKind) => kind === 'rounded' ? Math.min(16, box.width / 4, box.height / 4) : 0;

/** The place on a shape's outline straight in from a point on one side of its frame. The frame is unrotated, and `rotation` turns the place with the shape. */
export function anchorPoint(box: Bounds, kind: ShapeKind, anchor: { side: Side; at: number }, rotation = 0): Point {
  const { side } = anchor, at = clamp(anchor.at, 0, 1), level = side === 'top' || side === 'bottom';
  const length = level ? box.width : box.height, depth = level ? box.height : box.width;
  const corner = cornerOf(box, kind), run = clamp(at * length, corner, length - corner);
  const off = Math.abs(at * 2 - 1);
  // How far in the outline is, as a part of the frame's depth.
  let inset = 0;
  if (kind === 'ellipse') inset = (1 - Math.sqrt(1 - off * off)) / 2;
  else if (kind === 'diamond') inset = off / 2;
  else if (kind === 'triangle') inset = side === 'top' ? off : side === 'bottom' ? 0 : (1 - at) / 2;
  const deep = (side === 'top' || side === 'left' ? inset : 1 - inset) * depth;
  return rotatePoint(level ? { x: box.x + run, y: box.y + deep } : { x: box.x + deep, y: box.y + run }, middle(box), rotation);
}

type Place = { side: Side; at: number };

function nearestOnEllipse(box: Bounds, p: Point): Place & { distance: number } {
  const rx = box.width / 2, ry = box.height / 2, cx = box.x + rx, cy = box.y + ry;
  const away = (angle: number) => distance(p, { x: cx + rx * Math.cos(angle), y: cy + ry * Math.sin(angle) });
  let angle = 0, width = Math.PI / 32;
  for (let i = 1; i < 64; i++) if (away(i * width) < away(angle)) angle = i * width;
  for (; width > 1e-7; width /= 2) {
    if (away(angle - width) < away(angle)) angle -= width;
    else if (away(angle + width) < away(angle)) angle += width;
  }
  const u = Math.cos(angle), v = Math.sin(angle);
  const place: Place = Math.abs(v) >= Math.abs(u) ? { side: v < 0 ? 'top' : 'bottom', at: (u + 1) / 2 } : { side: u < 0 ? 'left' : 'right', at: (v + 1) / 2 };
  return { ...place, distance: away(angle) };
}

/** Each straight edge of a shape, with the side and place that a point partway along it belongs to. */
function edges(box: Bounds, kind: ShapeKind): [Point, Point, (t: number) => Place][] {
  const point = (side: Side, at: number) => anchorPoint(box, kind, { side, at });
  if (kind === 'diamond') return (['top', 'bottom'] as const).flatMap(end => (['left', 'right'] as const).map((side): [Point, Point, (t: number) => Place] => [
    point(end, .5), point(side, .5),
    t => t <= .5 ? { side: end, at: .5 + (side === 'left' ? -t : t) / 2 } : { side, at: end === 'top' ? t / 2 : 1 - t / 2 },
  ]));
  if (kind === 'triangle') return [
    ...(['left', 'right'] as const).map((side): [Point, Point, (t: number) => Place] => [
      point(side, 0), point(side, 1), t => t <= .25 ? { side: 'top', at: .5 + (side === 'left' ? -t : t) / 2 } : { side, at: t },
    ]),
    [point('bottom', 0), point('bottom', 1), at => ({ side: 'bottom', at })],
  ];
  const corner = cornerOf(box, kind);
  return (['top', 'right', 'bottom', 'left'] as const).map(side => {
    const length = side === 'top' || side === 'bottom' ? box.width : box.height, cut = length ? corner / length : 0;
    return [point(side, 0), point(side, 1), t => ({ side, at: length ? cut + t * (1 - 2 * cut) : .5 })];
  });
}

/** The closest place on a shape's outline, drawn to the middle of its side when that is within `magnet`. */
export function nearestAnchor(box: Bounds, kind: ShapeKind, p: Point, magnet = 0, rotation = 0): { side: Side; at: number; point: Point; distance: number } {
  if (rotation) {
    const found = nearestAnchor(box, kind, rotatePoint(p, middle(box), -rotation), magnet);
    return { ...found, point: rotatePoint(found.point, middle(box), rotation) };
  }
  let best: Place & { distance: number } | undefined;
  if (kind === 'ellipse') best = nearestOnEllipse(box, p);
  else for (const [a, b, place] of edges(box, kind)) {
    const { t, distance } = nearestOn(a, b, p);
    if (!best || distance < best.distance) best = { ...place(t), distance };
  }
  const { side, at, distance: away } = best!;
  const point = anchorPoint(box, kind, { side, at }), centre = anchorPoint(box, kind, { side, at: .5 });
  return distance(point, centre) <= magnet ? { side, at: .5, point: centre, distance: away } : { side, at, point, distance: away };
}
