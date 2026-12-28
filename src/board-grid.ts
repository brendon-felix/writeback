import type { Point } from './board';

export const gridKinds = ['square', 'isometric'] as const;
export type GridKind = (typeof gridKinds)[number];
/** The directions, in degrees, that a straight line may take. Each also allows its opposite. */
export const angleModes = {
  free: { label: 'Any angle', angles: [] },
  right: { label: 'Right angles (90°)', angles: [0, 90] },
  diagonal: { label: 'Diagonals (45°)', angles: [0, 45, 90, 135] },
  fine: { label: 'Fine (15°)', angles: [0, 15, 30, 45, 60, 75, 90, 105, 120, 135, 150, 165] },
  isometric: { label: 'Isometric (30°)', angles: [30, 90, 150] },
} as const satisfies Record<string, { label: string; angles: readonly number[] }>;
export type AngleMode = keyof typeof angleModes;

const baseStep = 20, closest = 14;
/** Every fourth line is stronger. Steps double, so strong lines stay on the grid at every density. */
export const majorEvery = 4;
const tilt = Math.PI / 6;

/** The spacing between grid lines on the board. It doubles or halves so lines stay 14 to 28 pixels apart. */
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

/** Where a straight line from `start` should end: along an allowed angle, on the grid, both, or neither. */
export function snapLine(start: Point, end: Point, mode: AngleMode, grid?: { kind: GridKind; step: number }): Point {
  const dx = end.x - start.x, dy = end.y - start.y;
  const { angles } = angleModes[mode];
  if (!angles.length || !dx && !dy) return grid ? snapToGrid(end, grid.kind, grid.step) : end;
  let along = { x: 1, y: 0 }, length = 0;
  for (const degrees of angles) {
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

/** The grid lines over a pane, as SVG paths in screen pixels. `fade` is how visible the fine lines are, from 0 to 1. */
export function gridLines(view: { x: number; y: number; zoom: number }, width: number, height: number, kind: GridKind) {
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
  return { minor, major, fade: Math.min(1, .35 + .65 * (step * view.zoom - closest) / closest) };
}
