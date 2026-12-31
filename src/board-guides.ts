import type { Bounds, Point } from './board';

type Axis = 'x' | 'y';
/** Something to line up with: the upright box around an item. */
export type GuideTarget = { id: string; box: Bounds };
/** A line through edges or middles that agree. It lies at `at` on its axis and runs between `from` and `to` on the other. */
export type Guide = { axis: Axis; at: number; from: number; to: number; ids: string[] };

const axes = ['x', 'y'] as const;
const lengthOf = (box: Bounds, axis: Axis) => axis === 'x' ? box.width : box.height;
/** A place across a box, from 0 at its left or top to 1 at its right or bottom. */
const along = (box: Bounds, axis: Axis, part: number) => box[axis] + lengthOf(box, axis) * part;
/** Edges line up with edges, and middles with middles. */
const partners = (part: number) => part === .5 ? [.5] : [0, 1];
const everyPart = [0, .5, 1];

/** The least move that brings one of these places onto a target, if any is within reach. */
function pull(axis: Axis, places: readonly { at: number; part: number }[], targets: readonly GuideTarget[], reach: number): number | undefined {
  let best: number | undefined;
  for (const { box } of targets) for (const { at, part } of places) for (const other of partners(part)) {
    const by = along(box, axis, other) - at;
    if (Math.abs(by) <= reach && (best === undefined || Math.abs(by) < Math.abs(best))) best = by;
  }
  return best;
}

/** How much further to move a box so that it lines up, each way on its own. */
export function alignBox(box: Bounds, targets: readonly GuideTarget[], reach: number): Point {
  const by = (axis: Axis) => pull(axis, everyPart.map(part => ({ at: along(box, axis, part), part })), targets, reach) ?? 0;
  return { x: by('x'), y: by('y') };
}

/** Where a dragged edge goes to meet the edge of a target. */
export const alignEdge = (axis: Axis, at: number, targets: readonly GuideTarget[], reach: number) => at + (pull(axis, [{ at, part: 0 }], targets, reach) ?? 0);

/** Adjust the scale of a box that keeps its proportions, so that whichever dragged edge is nearer to a target meets it. `way` is -1, 0 or 1 for each axis. */
export function alignScale(still: Point, way: Point, size: { width: number; height: number }, scale: number, targets: readonly GuideTarget[], reach: number): number {
  let best = scale, least = Infinity;
  for (const axis of axes) {
    const length = axis === 'x' ? size.width : size.height;
    if (!way[axis] || !length) continue;
    const by = pull(axis, [{ at: still[axis] + way[axis] * length * scale, part: 0 }], targets, reach);
    const next = by === undefined ? 0 : scale + by * way[axis] / length;
    if (by !== undefined && next > 0 && Math.abs(by) < least) { best = next; least = Math.abs(by); }
  }
  return best;
}

/** The guides for where a box has come to rest. `parts` limits them to the edges that are moving. */
export function findGuides(box: Bounds, targets: readonly GuideTarget[], slack = .05, parts: Record<Axis, readonly number[]> = { x: everyPart, y: everyPart }): Guide[] {
  const guides: Guide[] = [];
  for (const axis of axes) for (const part of parts[axis]) {
    const at = along(box, axis, part), across = axis === 'x' ? 'y' : 'x';
    const met = targets.filter(target => partners(part).some(other => Math.abs(along(target.box, axis, other) - at) <= slack));
    if (!met.length || guides.some(guide => guide.axis === axis && Math.abs(guide.at - at) <= slack)) continue;
    const boxes = [box, ...met.map(target => target.box)];
    guides.push({ axis, at, from: Math.min(...boxes.map(box => box[across])), to: Math.max(...boxes.map(box => along(box, across, 1))), ids: met.map(target => target.id) });
  }
  // Where both edges meet the same item, its middle does too and needs no line of its own.
  return guides.filter(({ axis, at, ids }) => Math.abs(along(box, axis, .5) - at) > slack || !lengthOf(box, axis)
    || !ids.every(id => [0, 1].every(part => guides.some(guide => guide.axis === axis && Math.abs(guide.at - along(box, axis, part)) <= slack && guide.ids.includes(id)))));
}
