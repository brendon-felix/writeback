import { lineHeight, textSize, type Point } from './board';

export const gridKinds = ['square', 'isometric'] as const;
export type GridKind = (typeof gridKinds)[number];
export const gridStyles = ['lines', 'dots'] as const;
export type GridStyle = (typeof gridStyles)[number];
/** Straight lines and rotated items can keep to multiples of this many degrees, which include the isometric directions. */
export const angleStep = 15;

/** At actual size, one step is one line of new text. */
const baseStep = textSize * lineHeight, closest = 20;
/** Every fourth line is stronger. Steps double, so strong lines stay on the grid at every density. */
export const majorEvery = 4;
const tilt = Math.PI / 6;

/** The spacing between grid lines on the board. It doubles or halves so lines stay 20 to 40 pixels apart. */
export function gridStep(zoom: number): number {
  return baseStep * 2 ** Math.ceil(Math.log2(closest / (baseStep * zoom)) - 1e-9);
}

/** Each set of parallel lines: the direction across them and the distance between them. */
function families(kind: GridKind, step: number) {
  if (kind === 'square') return [{ x: 1, y: 0, gap: step }, { x: 0, y: 1, gap: step }];
  const gap = step * Math.cos(tilt);
  return [{ x: 1, y: 0, gap }, { x: -Math.sin(tilt), y: Math.cos(tilt), gap }, { x: Math.sin(tilt), y: Math.cos(tilt), gap }];
}

/** The nearest place where grid lines cross. */
export function snapToGrid({ x, y }: Point, kind: GridKind, step: number): Point {
  if (kind === 'square') return { x: Math.round(x / step) * step, y: Math.round(y / step) * step };
  const gap = step * Math.cos(tilt), column = Math.floor(x / gap);
  // Crossings in neighbouring columns are half a step apart.
  const [a, b] = [column, column + 1].map(i => {
    const offset = i % 2 ? step / 2 : 0;
    return { x: i * gap, y: Math.round((y - offset) / step) * step + offset };
  });
  return Math.hypot(a.x - x, a.y - y) <= Math.hypot(b.x - x, b.y - y) ? a : b;
}

/** Where a straight line from `start` should end: along a 15° step, on the grid, both, or neither. */
export function snapLine(start: Point, end: Point, angled: boolean, grid?: { kind: GridKind; step: number }): Point {
  const dx = end.x - start.x, dy = end.y - start.y;
  if (!angled || !dx && !dy) return grid ? snapToGrid(end, grid.kind, grid.step) : end;
  let along = { x: 1, y: 0 }, length = 0;
  for (let degrees = 0; degrees < 180; degrees += angleStep) {
    const angle = degrees * Math.PI / 180, x = Math.cos(angle), y = Math.sin(angle), reach = dx * x + dy * y;
    if (Math.abs(reach) > Math.abs(length)) { along = { x, y }; length = reach; }
  }
  if (grid) {
    // Keep the angle exact and stop at the nearest grid line it crosses.
    let best = Infinity;
    for (const { x, y, gap } of families(grid.kind, grid.step)) {
      const rate = along.x * x + along.y * y;
      if (Math.abs(rate) < 1e-6) continue;
      const from = start.x * x + start.y * y;
      const reach = (Math.round((from + length * rate) / gap) * gap - from) / rate;
      if (Math.abs(reach - length) < Math.abs(best - length)) best = reach;
    }
    length = best;
  }
  return { x: start.x + along.x * length, y: start.y + along.y * length };
}

/** How near a quarter turn has to be to hold a free rotation. */
const quarterPull = 1.5;
/**
 * How far to turn something that began at `from` degrees and was dragged round by `by`, so that
 * it ends on a 15° step. Left free, it only settles on a quarter turn when it is almost there.
 */
export function snapRotation(from: number, by: number, stepped: boolean): number {
  const step = stepped ? angleStep : 90, near = Math.round((from + by) / step) * step - from;
  return stepped || Math.abs(near - by) <= quarterPull ? near : by;
}

type View = { x: number; y: number; zoom: number };
/** How visible the fine lines or dots are, from 0 to 1. They fade as they get closer together. */
const fade = (step: number, zoom: number) => Math.min(1, .5 + .5 * (step * zoom - closest) / closest);

/** The grid lines over a pane, as SVG paths in screen pixels. */
export function gridLines(view: View, width: number, height: number, kind: GridKind) {
  const step = gridStep(view.zoom);
  let minor = '', major = '';
  for (const { x, y, gap } of families(kind, step)) {
    const across = [0, width].flatMap(px => [0, height].map(py => (view.x + px / view.zoom) * x + (view.y + py / view.zoom) * y));
    for (let i = Math.ceil(Math.min(...across) / gap); i <= Math.max(...across) / gap; i++) {
      const at = (i * gap - view.x * x - view.y * y) * view.zoom;
      const n = (value: number) => Math.round(value * 10) / 10;
      const sharp = Math.round(at) + .5;
      const line = !y ? `M${sharp} 0V${height}` : !x ? `M0 ${sharp}H${width}` : `M0 ${n(at / y)}L${width} ${n((at - width * x) / y)}`;
      if (i % majorEvery) minor += line; else major += line;
    }
  }
  return { minor, major, fade: fade(step, view.zoom) };
}

/** A dot wherever grid lines cross, as tiny SVG strokes that round caps turn into dots. Dots where strong lines cross are stronger. */
export function gridDots(view: View, width: number, height: number, kind: GridKind) {
  const step = gridStep(view.zoom), square = kind === 'square', gap = square ? step : step * Math.cos(tilt);
  let minor = '', major = '';
  for (let i = Math.ceil(view.x / gap); i <= (view.x + width / view.zoom) / gap; i++) {
    const offset = !square && i % 2 ? .5 : 0;
    for (let j = Math.ceil(view.y / step - offset); j <= (view.y + height / view.zoom) / step - offset; j++) {
      const at = (value: number, from: number) => Math.round((value - from) * view.zoom) + .5;
      const dot = `M${at(i * gap, view.x)} ${at((j + offset) * step, view.y)}h.01`;
      // On an isometric grid, the slanted line through a crossing is counted from the first column.
      if (i % majorEvery || (square ? j : j + offset - i / 2) % majorEvery) minor += dot; else major += dot;
    }
  }
  return { minor, major, fade: fade(step, view.zoom) };
}
