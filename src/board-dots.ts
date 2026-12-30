import type { Point } from './board';

type Dot = Point & { r: number };

const fine = (value: number) => Math.round(value * 100) / 100;
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** From the middle of one dot to the next. The extra pixel keeps the thinnest dots apart. */
const gapOf = (width: number) => width * 2 + 1;
/** Only damaged or absurdly large items reach this. */
const mostDots = 50_000;

/**
 * Dots along an outline, as points almost without length to be stroked with round caps.
 * The spacing gives a little so that dots fall on both ends, and on every corner
 * unless some are too close together. A closed outline ends where it starts.
 */
export function outlineDots(outline: readonly Point[], size: number, cornered: boolean): string {
  const gap = gapOf(size), first = outline[0], last = outline[outline.length - 1];
  const legs = outline.slice(1).map((point, i) => [outline[i], point]);
  const runs = cornered && legs.length && legs.every(([a, b]) => distance(a, b) >= gap * .75) ? legs : [outline];
  const closed = outline.length > 2 && distance(first, last) < 1e-6;
  const dots: Point[] = [];
  for (const run of runs) {
    const total = run.reduce((sum, point, i) => i ? sum + distance(run[i - 1], point) : 0, 0);
    const count = Math.min(mostDots, Math.round(total / gap));
    let leg = 1, before = 0;
    dots.push(run[0]);
    for (let i = 1; i < count; i++) {
      const at = total * i / count;
      let length = distance(run[leg - 1], run[leg]);
      while (before + length < at && leg < run.length - 1) { before += length; leg++; length = distance(run[leg - 1], run[leg]); }
      const t = length ? (at - before) / length : 0;
      dots.push({ x: mix(run[leg - 1].x, run[leg].x, t), y: mix(run[leg - 1].y, run[leg].y, t) });
    }
    if (count && run === runs[runs.length - 1] && !closed) dots.push(last);
  }
  return dots.map(({ x, y }) => `M${fine(x)} ${fine(y)}h.01`).join('');
}

/**
 * Dots along ink of varying width. Each is placed from the one before it alone, so
 * those already drawn stay put as a stroke grows. They are spaced by straight distance,
 * since a hand trembling in one place would otherwise pile them up.
 */
export function placeDots([start, ...rest]: readonly Dot[]): Dot[] {
  const dots = [{ ...start }];
  let from = start;
  for (const to of rest) {
    for (;;) {
      const dot = dots[dots.length - 1], away = distance(dot, to);
      // A press or pause leaves its widest mark.
      if (away <= dot.r) dot.r = Math.max(dot.r, to.r);
      if (!(away >= gapOf(dot.r + to.r)) || dots.length >= mostDots) break;
      // Where the distance from the last dot first equals the gap, which changes with the width.
      const dx = to.x - from.x, dy = to.y - from.y, gap = gapOf(dot.r + from.r), widens = (to.r - from.r) * 2;
      const a = dx * dx + dy * dy - widens * widens, b = 2 * ((from.x - dot.x) * dx + (from.y - dot.y) * dy - gap * widens), c = distance(dot, from) ** 2 - gap * gap;
      const t = Math.max(0, Math.min(1, -2 * c / (b + Math.sqrt(Math.max(0, b * b - 4 * a * c))) || 0));
      from = { x: mix(from.x, to.x, t), y: mix(from.y, to.y, t), r: mix(from.r, to.r, t) };
      dots.push({ ...from });
    }
    from = to;
  }
  return dots;
}

/** Discs to be filled. */
export const discPath = (dots: readonly Dot[]) => dots.map(({ x, y, r }) => {
  const across = fine(r * 2), arc = `a${fine(r)} ${fine(r)} 0 1 0`;
  return `M${fine(x - r)} ${fine(y)}${arc} ${across} 0${arc} ${-across} 0Z`;
}).join('');
