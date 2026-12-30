import type { Pattern, Point } from './board';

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
function outlineDots(outline: readonly Point[], size: number, cornered: boolean): string {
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

/** Along the middle of a dash, and from there to the next. Round caps add the ink's width to one and take it from the other. */
const dashOf = (width: number) => ({ on: width * 2.5 + 3, off: width * 2.25 + 2 });

/** Cut a trail wherever `ends` says, given how far along each point is. Every other piece is left out. */
function cut<T extends Point>(trail: readonly T[], along: readonly number[], ends: Iterator<number>, blend: (a: T, b: T, t: number) => T): T[][] {
  const pieces: T[][] = [[trail[0]]];
  let on = true, end: number = ends.next().value;
  for (let i = 1; i < trail.length; i++) {
    while (end < along[i]) {
      const at = blend(trail[i - 1], trail[i], (end - along[i - 1]) / (along[i] - along[i - 1]));
      if (on) pieces[pieces.length - 1].push(at); else pieces.push([at]);
      on = !on;
      end = ends.next().value;
    }
    if (on) pieces[pieces.length - 1].push(trail[i]);
  }
  return pieces;
}

/**
 * Dashes along an outline, to be stroked with round caps. Their length gives a little so
 * that open ends get a whole dash, and corners the middle of one unless some are too close.
 */
function outlineDashes(outline: readonly Point[], size: number, cornered: boolean): string {
  const { on, off } = dashOf(size);
  const legs = outline.slice(1).map((point, i) => [outline[i], point]);
  const runs = cornered && legs.length && legs.every(([a, b]) => distance(a, b) >= on + off) ? legs : [outline];
  const closed = outline.length > 2 && distance(outline[0], outline[outline.length - 1]) < 1e-6;
  return runs.flatMap((run, i) => {
    let total = 0;
    const along = run.map((point, i) => total += i ? distance(run[i - 1], point) : 0);
    const first = closed || i ? on / 2 : on, last = closed || i < runs.length - 1 ? on / 2 : on;
    const gaps = Math.min(mostDots, Math.round((total - first - last + on) / (on + off)));
    if (gaps < 1) return [run];
    const scale = total / (first + last + gaps * off + (gaps - 1) * on);
    return cut(run, along, function* () {
      let end = first * scale;
      for (let gap = 0; gap < gaps; gap++) { yield end; yield end += off * scale; end += on * scale; }
      for (;;) yield Infinity;
    }(), (a, b, t) => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t) }));
  }).map(dash => `M${dash.map(({ x, y }) => `${fine(x)} ${fine(y)}`).join('L')}${dash.length === 1 ? 'h.01' : ''}`).join('');
}

export const outlineMarks = (pattern: Pattern, ...outline: Parameters<typeof outlineDots>) => (pattern === 'dotted' ? outlineDots : outlineDashes)(...outline);

/**
 * The pieces of a pen's trail that are inked when dashed. They are as long as suits the chosen
 * thickness, not the width at each place, and are measured from the start, so those already
 * drawn stay put as a stroke grows. A hand trembling in one place gets no further along.
 */
export function cutDashes(trail: readonly Dot[], size: number): Dot[][] {
  const { on, off } = dashOf(size);
  let still = trail[0], total = 0;
  const along = trail.map(spot => {
    const away = distance(still, spot);
    if (away >= .5) { total += away; still = spot; }
    return total;
  });
  return cut(trail, along, function* () {
    for (let i = 0; i < mostDots; i++) { yield i * (on + off) + on; yield (i + 1) * (on + off); }
    for (;;) yield Infinity;
  }(), (a, b, t) => ({ x: mix(a.x, b.x, t), y: mix(a.y, b.y, t), r: mix(a.r, b.r, t) }));
}

/** Discs to be filled. */
export const discPath = (dots: readonly Dot[]) => dots.map(({ x, y, r }) => {
  const across = fine(r * 2), arc = `a${fine(r)} ${fine(r)} 0 1 0`;
  return `M${fine(x - r)} ${fine(y)}${arc} ${across} 0${arc} ${-across} 0Z`;
}).join('');
