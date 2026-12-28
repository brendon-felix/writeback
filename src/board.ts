import { getStroke } from 'perfect-freehand';
import { boardColors, highlightColors, type BoardColor } from './board-picture';
import { anchorPoint, headPath, lineInside, lineOutline, linePath, lineTouches } from './board-lines';
import { shownRuns, textLines, type TextLine, type TextStyle } from './board-text';

export { boardColors, colorStyle, darkBoard, isBoard, type BoardColor } from './board-picture';

// A board is an ordinary SVG picture. Its <metadata> holds the editable
// strokes and text; the drawing around it is regenerated on every save.
export type BoardPoint = [x: number, y: number, pressure: number];
export type BoardStroke = { id: string; type: 'stroke'; color: BoardColor; size: number; pressure: boolean; points: BoardPoint[] };
export type BoardText = { id: string; type: 'text'; color: BoardColor; size: number; x: number; y: number; text: string };
export type Point = { x: number; y: number };
export const shapeKinds = ['rectangle', 'rounded', 'ellipse', 'diamond', 'triangle'] as const;
export type ShapeKind = (typeof shapeKinds)[number];
/** The frame runs along the middle of the outline, so half of `size` lies outside it. */
export type BoardShape = { id: string; type: 'shape'; kind: ShapeKind; color: BoardColor; size: number; filled: boolean; x: number; y: number; width: number; height: number };
export const sides = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof sides)[number];
/** A place on another item's edge: `at` runs from 0 to 1, left to right or top to bottom. */
export type Anchor = { id: string; side: Side; at: number };
export const lineRoutes = ['straight', 'elbow', 'curve'] as const;
export type LineRoute = (typeof lineRoutes)[number];
/** A line through two or more nodes. An attached end keeps its anchor, and its node is where that anchor last was. */
export type BoardLine = { id: string; type: 'line'; route: LineRoute; color: BoardColor; size: number; nodes: Point[]; tail: boolean; head: boolean; from?: Anchor; to?: Anchor };
export type BoardItem = BoardStroke | BoardText | BoardShape | BoardLine;
/** How an embed last looked, by its source. It gives the saved picture something to show and is redrawn while the board is open. */
export type EmbedPreview = { width: number; height: number; svg: string; /** Drawn by an older version, so worth saving again. */ stale?: boolean };
export type Previews = ReadonlyMap<string, EmbedPreview>;
export type Bounds = { x: number; y: number; width: number; height: number };

export const boardSuffix = '.board.svg';
export const boardName = 'Untitled whiteboard';
export const lineHeight = 1.35;
export const codeScale = .9;
const metadataId = 'writeback-board';
const formatVersion = 1;
/** Raise this when embeds are drawn better, so boards replace their saved previews when next opened. */
const previewVersion = 2;
const margin = 32;

export const isBlank = (item: BoardItem) => item.type === 'text' && textLines(item).every(line => !shownRuns(line).some(run => run.text.trim()));

const round = (value: number) => Math.round(value * 10) / 10;

const outlines = new WeakMap<BoardStroke, string>();
export function strokePath(stroke: BoardStroke, last = true): string {
  const known = last && outlines.get(stroke);
  if (known) return known;
  const outline = getStroke(stroke.points, {
    size: stroke.size, thinning: .55, smoothing: .5, streamline: .4, simulatePressure: !stroke.pressure, last,
  });
  if (!outline.length) return '';
  // Join the midpoints of the outline with quadratic curves.
  const mid = (i: number) => {
    const [ax, ay] = outline[i], [bx, by] = outline[(i + 1) % outline.length];
    return `${round((ax + bx) / 2)} ${round((ay + by) / 2)}`;
  };
  const path = `M${mid(outline.length - 1)}${outline.map(([x, y], i) => `Q${round(x)} ${round(y)} ${mid(i)}`).join('')}Z`;
  if (last) outlines.set(stroke, path);
  return path;
}

const cornerRadius = ({ width, height }: BoardShape) => Math.min(16, width / 4, height / 4);

/** The corners of a shape's outline, with enough of them on curves to look smooth. */
function shapeOutline(shape: BoardShape): Point[] {
  const { kind, x, y, width, height } = shape;
  const right = x + width, bottom = y + height, cx = x + width / 2, cy = y + height / 2;
  if (kind === 'diamond') return [{ x: cx, y }, { x: right, y: cy }, { x: cx, y: bottom }, { x, y: cy }];
  if (kind === 'triangle') return [{ x: cx, y }, { x: right, y: bottom }, { x, y: bottom }];
  if (kind === 'rectangle') return [{ x, y }, { x: right, y }, { x: right, y: bottom }, { x, y: bottom }];
  const around = (cx: number, cy: number, rx: number, ry: number, turn: number) => ({ x: cx + rx * Math.cos(turn), y: cy + ry * Math.sin(turn) });
  if (kind === 'ellipse') {
    const count = Math.max(24, Math.min(256, Math.ceil(Math.PI * Math.sqrt(Math.max(width, height)))));
    return Array.from({ length: count }, (_, i) => around(cx, cy, width / 2, height / 2, i / count * Math.PI * 2));
  }
  const r = cornerRadius(shape);
  return [[right - r, bottom - r], [x + r, bottom - r], [x + r, y + r], [right - r, y + r]]
    .flatMap(([cx, cy], corner) => Array.from({ length: 9 }, (_, i) => around(cx, cy, r, r, (corner + i / 8) * Math.PI / 2)));
}

export function shapePath(shape: BoardShape): string {
  const { kind, x, y, width, height } = shape;
  const left = round(x), top = round(y), right = round(x + width), bottom = round(y + height);
  if (kind === 'ellipse') {
    const arc = `A${round(width / 2)} ${round(height / 2)} 0 0 1`, middle = round(y + height / 2);
    return `M${left} ${middle}${arc} ${right} ${middle}${arc} ${left} ${middle}Z`;
  }
  if (kind === 'rounded') {
    const r = cornerRadius(shape), arc = `A${round(r)} ${round(r)} 0 0 1`;
    const x1 = round(x + r), x2 = round(x + width - r), y1 = round(y + r), y2 = round(y + height - r);
    return `M${x1} ${top}H${x2}${arc} ${right} ${y1}V${y2}${arc} ${x2} ${bottom}H${x1}${arc} ${left} ${y2}V${y1}${arc} ${x1} ${top}Z`;
  }
  return `M${shapeOutline(shape).map(point => `${round(point.x)} ${round(point.y)}`).join('L')}Z`;
}

export type MeasureText = (text: string, size: number, style: TextStyle) => number;
const estimate: MeasureText = (text, size) => [...text].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e7f ? 1 : .62), 0) * size;

const noPreviews: Previews = new Map();
const usualSize = 20;
export const minTextSize = 8, maxTextSize = 400;
/** Rendered Markdown grows with its text, so each size has a preview of its own. */
export const previewKey = (line: TextLine, size: number) => line.rich && size !== usualSize ? `${size}|${line.embed}` : line.embed!;

function preview(line: TextLine, size: number, previews: Previews): EmbedPreview | undefined {
  if (line.embed === undefined) return;
  const known = previews.get(previewKey(line, size));
  if (known || !line.rich) return known;
  // Until this size has been drawn, scale another.
  for (const [key, { width, height, svg }] of previews) {
    const from = key === line.embed ? usualSize : key.endsWith(`|${line.embed}`) ? Number(key.slice(0, -line.embed.length - 1)) : 0;
    if (!(from > 0)) continue;
    const scale = size / from;
    return { width: width * scale, height: height * scale, svg: `<g transform="scale(${scale})">${svg}</g>`, stale: true };
  }
}
const rows = (line: TextLine) => line.rich ? line.embed!.split('\n') : undefined;
const lineTall = (line: TextLine, size: number, previews: Previews) => preview(line, size, previews)?.height ?? line.scale * size * lineHeight * (rows(line)?.length ?? 1);

function lineWidth(line: TextLine, size: number, measure: MeasureText, previews: Previews) {
  const embed = preview(line, size, previews);
  if (embed) return embed.width;
  const source = rows(line);
  if (source) return Math.max(...source.map(row => measure(row, size, {})));
  return shownRuns(line).reduce((width, run) => width + measure(run.text, size * line.scale, run.style), 0);
}

export function textBounds(item: BoardText, measure: MeasureText = estimate, previews = noPreviews): Bounds {
  const lines = textLines(item);
  return { x: item.x, y: item.y, width: Math.max(...lines.map(line => lineWidth(line, item.size, measure, previews))),
    height: lines.reduce((height, line) => height + lineTall(line, item.size, previews), 0) };
}

/** The place in the source nearest a point on the formatted text. */
export function textOffset(item: BoardText, x: number, y: number, measure: MeasureText = estimate, previews = noPreviews): number {
  const lines = textLines(item);
  let bottom = item.y;
  const line = lines.find(line => y < (bottom += lineTall(line, item.size, previews))) ?? lines[lines.length - 1];
  if (line.embed !== undefined) return line.to;
  const runs = shownRuns(line);
  let left = item.x;
  for (const run of runs) {
    const width = (length: number) => measure(run.text.slice(0, length), item.size * line.scale, run.style);
    if (x < left + width(run.text.length)) {
      let column = 0;
      while (column < run.text.length && left + (width(column) + width(column + 1)) / 2 < x) column++;
      return column === run.text.length ? run.to : Math.min(run.to, run.from + column);
    }
    left += width(run.text.length);
  }
  return line.to;
}

function extent(points: readonly Point[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

const extents = new WeakMap<BoardItem, Bounds>();
/** The box an item is laid out in, leaving out the thickness of its ink. */
export function itemFrame(item: BoardItem, measure?: MeasureText, previews?: Previews): Bounds {
  if (item.type === 'text') return textBounds(item, measure, previews);
  if (item.type === 'shape') return { x: item.x, y: item.y, width: item.width, height: item.height };
  let box = extents.get(item);
  if (!box) extents.set(item, box = extent(item.type === 'line' ? lineOutline(item) : item.points.map(([x, y]) => ({ x, y }))));
  return box;
}

export function boardBounds(items: readonly BoardItem[], measure?: MeasureText, previews?: Previews): Bounds | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const add = (x: number, y: number) => {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  };
  for (const item of items) {
    if (isBlank(item)) continue;
    if (item.type === 'stroke') {
      for (const [x, y] of item.points) { add(x - item.size, y - item.size); add(x + item.size, y + item.size); }
    } else {
      const { x, y, width, height } = itemFrame(item, measure, previews);
      const pad = item.type === 'text' ? 0 : item.size / 2;
      add(x - pad, y - pad); add(x + width + pad, y + height + pad);
      // The barbs of an arrowhead reach out to either side of the line.
      const barbs = item.type === 'line' ? headPath(item).match(/-?[\d.]+/g)?.map(Number) ?? [] : [];
      for (let i = 0; i < barbs.length; i += 2) { add(barbs[i] - pad, barbs[i + 1] - pad); add(barbs[i] + pad, barbs[i + 1] + pad); }
    }
  }
  return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

/** Whether a stroke's ink comes within `reach` of the line from a to b. */
export function strokeTouches(stroke: BoardStroke, a: { x: number; y: number }, b: { x: number; y: number }, reach: number): boolean {
  const limit = reach + stroke.size / 2;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, reach)));
  const { points } = stroke;
  for (let step = 0; step <= steps; step++) {
    const x = a.x + (b.x - a.x) * step / steps, y = a.y + (b.y - a.y) * step / steps;
    for (let i = 0; i < points.length; i++) {
      const [px, py] = points[i], [qx, qy] = points[Math.min(i + 1, points.length - 1)];
      const dx = qx - px, dy = qy - py;
      const t = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - px - t * dx, y - py - t * dy) <= limit) return true;
    }
  }
  return false;
}

function segmentInside(px: number, py: number, qx: number, qy: number, box: Bounds): boolean {
  let from = 0, to = 1;
  for (const [start, delta, low, high] of [[px, qx - px, box.x, box.x + box.width], [py, qy - py, box.y, box.y + box.height]]) {
    if (!delta) { if (start < low || start > high) return false; continue; }
    const a = (low - start) / delta, b = (high - start) / delta;
    from = Math.max(from, Math.min(a, b));
    to = Math.min(to, Math.max(a, b));
  }
  return from <= to;
}

/** Whether any of a stroke's ink is inside a rectangle, including a segment that only crosses it. */
export function strokeInside({ points }: BoardStroke, box: Bounds): boolean {
  return points.some(([px, py], i) => {
    const [qx, qy] = points[Math.min(i + 1, points.length - 1)];
    return segmentInside(px, py, qx, qy, box);
  });
}

function pointGap(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** The shortest distance between two segments, which is nothing where they cross. */
function segmentGap(a: Point, b: Point, c: Point, d: Point) {
  const turn = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  if (turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0) return 0;
  return Math.min(pointGap(a, c, d), pointGap(b, c, d), pointGap(c, a, b), pointGap(d, a, b));
}

function surrounds(outline: readonly Point[], { x, y }: Point) {
  let within = false;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length];
    if (p.y > y !== q.y > y && x < p.x + (y - p.y) / (q.y - p.y) * (q.x - p.x)) within = !within;
  });
  return within;
}

/** Whether an item's ink comes within `reach` of the line from a to b. Text is found by its element instead. */
export function itemTouches(item: BoardItem, a: Point, b: Point, reach: number): boolean {
  if (item.type === 'text') return false;
  if (item.type === 'stroke') return strokeTouches(item, a, b, reach);
  if (item.type === 'line') return lineTouches(item, a, b, reach);
  const outline = shapeOutline(item), limit = reach + item.size / 2;
  return item.filled && surrounds(outline, a) || outline.some((p, i) => segmentGap(a, b, p, outline[(i + 1) % outline.length]) <= limit);
}

/** Whether any of an item's ink is in a rectangle. The empty middle of an unfilled shape doesn't count. */
export function itemInside(item: BoardItem, box: Bounds): boolean {
  if (item.type === 'text') return false;
  if (item.type === 'stroke') return strokeInside(item, box);
  if (item.type === 'line') return lineInside(item, box);
  const outline = shapeOutline(item);
  return item.filled && surrounds(outline, box) || outline.some((p, i) => {
    const q = outline[(i + 1) % outline.length];
    return segmentInside(p.x, p.y, q.x, q.y, box);
  });
}

export function moveItem<T extends BoardItem>(item: T, dx: number, dy: number): T {
  if (item.type === 'stroke') return { ...item, points: item.points.map(([x, y, p]): BoardPoint => [x + dx, y + dy, p]) };
  if (item.type === 'line') return { ...item, nodes: item.nodes.map(({ x, y }) => ({ x: x + dx, y: y + dy })) };
  return { ...item, x: item.x + dx, y: item.y + dy };
}

/** The line with each anchor replaced, or left out where there is no replacement. */
function mapAnchors({ from, to, ...line }: BoardLine, change: (anchor: Anchor, end: 'from' | 'to') => Anchor | undefined): BoardLine {
  const start = from && change(from, 'from'), end = to && change(to, 'to');
  return { ...line, ...(start ? { from: start } : {}), ...(end ? { to: end } : {}) };
}

/** Move the chosen items. Lines come loose from what stays behind, and follow when both their ends move. */
export function moveItems(items: readonly BoardItem[], ids: ReadonlySet<string>, dx: number, dy: number): BoardItem[] {
  if (!dx && !dy) return [...items];
  return items.map(item => {
    if (item.type !== 'line') return ids.has(item.id) ? moveItem(item, dx, dy) : item;
    if (ids.has(item.id)) return moveItem(mapAnchors(item, anchor => ids.has(anchor.id) ? anchor : undefined), dx, dy);
    return item.from && item.to && ids.has(item.from.id) && ids.has(item.to.id) ? moveItem(item, dx, dy) : item;
  });
}

/** Fit an item to a new frame, given the frame it was in. Ink keeps its thickness. */
export function resizeItem<T extends BoardItem>(item: T, from: Bounds, to: Bounds): T {
  const across = from.width ? to.width / from.width : 1, down = from.height ? to.height / from.height : 1;
  const mapX = (x: number) => to.x + (x - from.x) * across, mapY = (y: number) => to.y + (y - from.y) * down;
  if (item.type === 'stroke') return { ...item, points: item.points.map(([x, y, p]): BoardPoint => [mapX(x), mapY(y), p]) };
  if (item.type === 'line') return { ...item, nodes: item.nodes.map(({ x, y }) => ({ x: mapX(x), y: mapY(y) })) };
  const x = mapX(item.x), y = mapY(item.y);
  if (item.type === 'shape') return { ...item, x, y, width: item.width * across, height: item.height * down };
  return { ...item, x, y, size: Math.max(minTextSize, Math.min(maxTextSize, item.size * Math.min(across, down))) };
}

/** Bring attached line ends to where their items are now, and let go of items that are gone. */
export function followAnchors(items: readonly BoardItem[], measure?: MeasureText, previews?: Previews): readonly BoardItem[] {
  if (!items.some(item => item.type === 'line' && (item.from || item.to))) return items;
  const targets = new Map(items.map(item => [item.id, item]));
  let changed = false;
  const next = items.map(item => {
    if (item.type !== 'line' || !item.from && !item.to) return item;
    const nodes = [...item.nodes];
    let moved = false, loose = false;
    const line = mapAnchors(item, (anchor, which) => {
      const target = targets.get(anchor.id);
      if (!target || target.type === 'line' || isBlank(target)) { loose = true; return; }
      const place = anchorPoint(itemFrame(target, measure, previews), target.type === 'shape' ? target.kind : 'rectangle', anchor);
      const end = which === 'from' ? 0 : nodes.length - 1;
      if (Math.abs(place.x - nodes[end].x) > .05 || Math.abs(place.y - nodes[end].y) > .05) { nodes[end] = place; moved = true; }
      return anchor;
    });
    if (!moved && !loose) return item;
    changed = true;
    return moved ? { ...line, nodes } : line;
  });
  return changed ? next : items;
}

/** Copies of the chosen items, attached to each other as the originals were. */
export function copyItems(items: readonly BoardItem[], ids: ReadonlySet<string>, dx: number, dy: number): BoardItem[] {
  const chosen = items.filter(item => ids.has(item.id));
  const copies = new Map(chosen.map(item => [item.id, crypto.randomUUID() as string]));
  return chosen.map(item => {
    const copy = { ...moveItem(item, dx, dy), id: copies.get(item.id)! };
    return copy.type !== 'line' ? copy : mapAnchors(copy, anchor => {
      const id = copies.get(anchor.id);
      return id === undefined ? undefined : { ...anchor, id };
    });
  });
}

export function xml(text: string) {
  // Pasted text can hold characters that XML cannot represent, even escaped.
  return text.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const fillOf = ({ color }: BoardItem) => color === 'ink' ? '' : ` fill="${boardColors[color].light}"`;

function writeText(item: BoardText, measure: MeasureText = estimate, previews: Previews, ids: ReadonlyMap<string, number>) {
  let top = item.y;
  const behind: string[] = [], spans: string[] = [];
  for (const line of textLines(item)) {
    const embed = preview(line, item.size, previews);
    if (embed) {
      behind.push(`<use href="#embed-${ids.get(previewKey(line, item.size))}" x="${round(item.x)}" y="${round(top)}"${line.rich ? fillOf(item) : ''}/>`);
      top += embed.height;
      continue;
    }
    const size = item.size * line.scale;
    const source = rows(line);
    if (source) {
      for (const row of source) {
        spans.push(`<tspan x="${round(item.x)}" y="${round(top + size * 1.03)}" font-size="${round(size)}">${xml(row)}</tspan>`);
        top += size * lineHeight;
      }
      continue;
    }
    let x = item.x, first = true;
    for (const { text, style, link } of shownRuns(line)) {
      const width = measure(text, size, style);
      if (style.highlight) behind.push(`<rect x="${round(x)}" y="${round(top + size * .1)}" width="${round(width)}" height="${round(size * 1.15)}" rx="3" fill="${typeof style.highlight === 'string' ? `${highlightColors[style.highlight]}" fill-opacity=".4` : '#f3d98b'}"/>`);
      const attributes = [
        first && `x="${round(x)}" y="${round(top + size * 1.03)}"`,
        `font-size="${round(style.code ? size * codeScale : size)}"`,
        style.bold && 'font-weight="700"', style.italic && 'font-style="italic"', link && 'fill="#345e59"',
        (style.strike || link) && `text-decoration="${[style.strike && 'line-through', link && 'underline'].filter(Boolean).join(' ')}"`,
        style.code && 'font-family="ui-monospace, Menlo, Consolas, monospace"',
      ].filter(Boolean).join(' ');
      spans.push(`<tspan ${attributes}>${xml(text)}</tspan>`);
      x += width;
      first = false;
    }
    top += size * lineHeight;
  }
  return `${behind.join('')}<text xml:space="preserve"${fillOf(item)}>${spans.join('')}</text>`;
}

/** Outlined ink names its colour even when black, so that the dark picture can change it. */
function writeInk(item: BoardStroke | BoardShape | BoardLine): string {
  if (item.type === 'stroke') return `<path d="${strokePath(item)}"${fillOf(item)}/>`;
  const color = boardColors[item.color].light, pen = `stroke="${color}" stroke-width="${item.size}"`;
  if (item.type === 'shape') return `<path d="${shapePath(item)}" ${item.filled ? `fill="${color}" fill-opacity="0.14"` : 'fill="none"'} ${pen} stroke-linejoin="round"/>`;
  return [linePath(item), headPath(item)].filter(Boolean)
    .map(path => `<path d="${path}" fill="none" ${pen} stroke-linecap="round" stroke-linejoin="round"/>`).join('');
}

function saved(item: BoardItem) {
  if (item.type === 'text') return { ...item, x: round(item.x), y: round(item.y) };
  if (item.type === 'shape') return { ...item, x: round(item.x), y: round(item.y), width: round(item.width), height: round(item.height) };
  if (item.type === 'line') return mapAnchors({ ...item, nodes: item.nodes.map(({ x, y }) => ({ x: round(x), y: round(y) })) },
    anchor => ({ ...anchor, at: Math.round(anchor.at * 1e4) / 1e4 }));
  // Points are flat [x, y, pressure, …] lists; pressure is left out unless a pen supplied it.
  return { ...item, points: item.points.flatMap(([x, y, p]) => item.pressure ? [round(x), round(y), Math.round(p * 100) / 100] : [round(x), round(y)]) };
}

export function writeBoard(all: readonly BoardItem[], measure?: MeasureText, previews = noPreviews): Uint8Array {
  const items = all.filter(item => !isBlank(item));
  const bounds = boardBounds(items, measure, previews) ?? { x: 0, y: 0, width: 640, height: 400 };
  const x = Math.floor(bounds.x - margin), y = Math.floor(bounds.y - margin);
  const width = Math.ceil(bounds.width + margin * 2), height = Math.ceil(bounds.height + margin * 2);
  const used = new Map<string, EmbedPreview & { source: string; size?: number }>();
  for (const item of items) if (item.type === 'text') for (const line of textLines(item)) {
    const shown = preview(line, item.size, previews), key = previewKey(line, item.size);
    if (shown) used.set(key, { ...shown, source: line.embed!, ...(key === line.embed ? {} : { size: item.size }) });
  }
  const ids = new Map([...used.keys()].map((key, i) => [key, i]));
  // Leave plenty of room under the file limit for ink; past this, previews keep only their text.
  let room = 5_000_000;
  const embeds = [...used.values()].map(({ svg }, i) => {
    const shown = svg.length <= room ? svg : svg.replace(/<image\b[^>]*\/>/g, '');
    room -= shown.length;
    return `<g id="embed-${i}">${shown}</g>`;
  });
  const data = {
    version: formatVersion,
    items: items.map(saved),
    ...(used.size ? { previews: [...used.values()].some(({ stale }) => stale) ? 1 : previewVersion, embeds: [...used.values()].map(({ source, width, height, size }) => ({ source, width, height, ...(size ? { size } : {}) })) } : {}),
  };
  const ink = items.flatMap(item => item.type === 'text' ? [] : [writeInk(item)]);
  const texts = items.flatMap(item => item.type === 'text' ? [writeText(item, measure, previews, ids)] : []);
  return new TextEncoder().encode([
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}">`,
    `<metadata id="${metadataId}">${xml(JSON.stringify(data))}</metadata>`,
    ...(embeds.length ? [`<defs fill="#322b2c">${embeds.join('')}</defs>`] : []),
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fffdfb"/>`,
    `<g fill="#322b2c" font-family="system-ui, sans-serif">`, ...texts, ...ink, '</g>', '</svg>', '',
  ].join('\n'));
}

const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value));

const isAnchor = (value: any) => value === undefined || !!value && typeof value.id === 'string' && sides.includes(value.side) && finite(value.at) && value.at >= 0 && value.at <= 1;

function readItem(value: any): BoardItem | undefined {
  if (!value || typeof value.id !== 'string' || typeof value.color !== 'string' || !Object.hasOwn(boardColors, value.color) || !finite(value.size) || value.size <= 0) return;
  const { id, color, size } = value;
  if (value.type === 'text') {
    const { x, y, text } = value;
    return finite(x, y) && typeof text === 'string' ? { id, type: 'text', color, size, x, y, text } : undefined;
  }
  if (value.type === 'shape') {
    const { kind, filled, x, y, width, height } = value;
    return shapeKinds.includes(kind) && typeof filled === 'boolean' && finite(x, y, width, height) && width >= 0 && height >= 0
      ? { id, type: 'shape', kind, color, size, filled, x, y, width, height } : undefined;
  }
  if (value.type === 'line') {
    const { route, nodes, tail, head, from, to } = value;
    if (!lineRoutes.includes(route) || typeof tail !== 'boolean' || typeof head !== 'boolean' || !isAnchor(from) || !isAnchor(to)
      || !Array.isArray(nodes) || nodes.length < 2 || !nodes.every(node => finite(node?.x, node?.y))) return;
    return mapAnchors({ id, type: 'line', route, color, size, nodes: nodes.map(({ x, y }) => ({ x, y })), tail, head, from, to },
      ({ id, side, at }) => ({ id, side, at }));
  }
  const { pressure, points: flat } = value;
  const step = pressure ? 3 : 2;
  if (value.type !== 'stroke' || typeof pressure !== 'boolean' || !Array.isArray(flat) || !flat.length || flat.length % step || !flat.every(n => finite(n))) return;
  const points: BoardPoint[] = [];
  for (let i = 0; i < flat.length; i += step) points.push([flat[i], flat[i + 1], pressure ? flat[i + 2] : .5]);
  return { id, type: 'stroke', color, size, pressure, points };
}

/** The editable items, or nothing if this SVG has no board data that this version fully understands. */
export function readBoard(bytes: ArrayBuffer | Uint8Array): BoardItem[] | undefined {
  try {
    const parsed = new DOMParser().parseFromString(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'image/svg+xml');
    const source = [...parsed.documentElement.children].find(child => child.localName === 'metadata' && child.id === metadataId)?.textContent;
    if (!source) return;
    const data = JSON.parse(source);
    if (data.version !== formatVersion || !Array.isArray(data.items)) return;
    const items: (BoardItem | undefined)[] = data.items.map(readItem);
    if (items.some(item => !item) || new Set(items.map(item => item!.id)).size !== items.length) return;
    return items as BoardItem[];
  } catch { return; }
}

export function readPreviews(bytes: ArrayBuffer | Uint8Array): Map<string, EmbedPreview> {
  const previews = new Map<string, EmbedPreview>();
  try {
    const parsed = new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'image/svg+xml');
    const { embeds, previews: drawn } = JSON.parse(parsed.getElementById(metadataId)?.textContent ?? '{}');
    if (Array.isArray(embeds)) embeds.forEach((value, i) => {
      const drawing = parsed.getElementById(`embed-${i}`);
      if (!drawing || typeof value?.source !== 'string' || !finite(value.width, value.height) || !(value.width > 0) || !(value.height > 0)) return;
      previews.set(finite(value.size) ? `${value.size}|${value.source}` : value.source, { width: value.width, height: value.height, svg: drawing.innerHTML, ...(drawn === previewVersion ? {} : { stale: true }) });
    });
  } catch { /* Previews are redrawn when the board is shown. */ }
  return previews;
}
