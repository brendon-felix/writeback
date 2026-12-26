import { getStroke } from 'perfect-freehand';
import { shownRuns, textLines, type TextLine, type TextStyle } from './board-text';

// A board is an ordinary SVG picture. Its <metadata> holds the editable
// strokes and text; the drawing around it is regenerated on every save.
export type BoardPoint = [x: number, y: number, pressure: number];
/** The saved picture always has light paper, so it uses the light colours. The board picks by theme. */
export const boardColors = {
  ink: { label: 'Black', light: '#322b2c', dark: '#dedcda' },
  red: { label: 'Red', light: '#c0392f', dark: '#f08a7e' },
  orange: { label: 'Orange', light: '#b8600f', dark: '#eea45c' },
  green: { label: 'Green', light: '#2f7a45', dark: '#86cf98' },
  blue: { label: 'Blue', light: '#2563b0', dark: '#85b4f5' },
  purple: { label: 'Purple', light: '#7a47a8', dark: '#c4a1ec' },
} as const;
export type BoardColor = keyof typeof boardColors;
export const colorStyle = (color: BoardColor) => `light-dark(${boardColors[color].light}, ${boardColors[color].dark})`;
export type BoardStroke = { id: string; type: 'stroke'; color: BoardColor; size: number; pressure: boolean; points: BoardPoint[] };
export type BoardText = { id: string; type: 'text'; color: BoardColor; size: number; x: number; y: number; text: string };
export type BoardItem = BoardStroke | BoardText;
/** How an embed last looked, by its source. It gives the saved picture something to show and is redrawn while the board is open. */
export type EmbedPreview = { width: number; height: number; svg: string };
export type Previews = ReadonlyMap<string, EmbedPreview>;
export type Bounds = { x: number; y: number; width: number; height: number };

export const boardSuffix = '.board.svg';
export const boardName = 'Untitled whiteboard';
export const lineHeight = 1.35;
export const codeScale = .9;
const metadataId = 'writeback-board';
const formatVersion = 1;
const margin = 32;

export function isBoard(path?: string) { return /\.board\.svg$/i.test(path ?? ''); }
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

export type MeasureText = (text: string, size: number, style: TextStyle) => number;
const estimate: MeasureText = (text, size) => [...text].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e7f ? 1 : .62), 0) * size;

const noPreviews: Previews = new Map();
const preview = (line: TextLine, previews: Previews) => line.embed === undefined ? undefined : previews.get(line.embed);
const lineTall = (line: TextLine, size: number, previews: Previews) => preview(line, previews)?.height ?? line.scale * size * lineHeight;

function lineWidth(line: TextLine, size: number, measure: MeasureText, previews: Previews) {
  const embed = preview(line, previews);
  if (embed) return embed.width;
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
      const { x, y, width, height } = textBounds(item, measure, previews);
      add(x, y); add(x + width, y + height);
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

/** Whether any of a stroke's ink is inside a rectangle, including a segment that only crosses it. */
export function strokeInside({ points }: BoardStroke, box: Bounds): boolean {
  return points.some(([px, py], i) => {
    const [qx, qy] = points[Math.min(i + 1, points.length - 1)];
    let from = 0, to = 1;
    for (const [start, delta, low, high] of [[px, qx - px, box.x, box.x + box.width], [py, qy - py, box.y, box.y + box.height]]) {
      if (!delta) { if (start < low || start > high) return false; continue; }
      const a = (low - start) / delta, b = (high - start) / delta;
      from = Math.max(from, Math.min(a, b));
      to = Math.min(to, Math.max(a, b));
    }
    return from <= to;
  });
}

export function moveItem<T extends BoardItem>(item: T, dx: number, dy: number): T {
  return item.type === 'stroke' ? { ...item, points: item.points.map(([x, y, p]): BoardPoint => [x + dx, y + dy, p]) }
    : { ...item, x: item.x + dx, y: item.y + dy };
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
    const embed = preview(line, previews);
    if (embed) {
      behind.push(`<use href="#embed-${ids.get(line.embed!)}" x="${round(item.x)}" y="${round(top)}"/>`);
      top += embed.height;
      continue;
    }
    const size = item.size * line.scale;
    let x = item.x, first = true;
    for (const { text, style } of shownRuns(line)) {
      const width = measure(text, size, style);
      if (style.highlight) behind.push(`<rect x="${round(x)}" y="${round(top + size * .1)}" width="${round(width)}" height="${round(size * 1.15)}" rx="3" fill="#f3d98b"/>`);
      const attributes = [
        first && `x="${round(x)}" y="${round(top + size * 1.03)}"`,
        `font-size="${round(style.code ? size * codeScale : size)}"`,
        style.bold && 'font-weight="700"', style.italic && 'font-style="italic"', style.strike && 'text-decoration="line-through"',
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

export function writeBoard(all: readonly BoardItem[], measure?: MeasureText, previews = noPreviews): Uint8Array {
  const items = all.filter(item => !isBlank(item));
  const bounds = boardBounds(items, measure, previews) ?? { x: 0, y: 0, width: 640, height: 400 };
  const x = Math.floor(bounds.x - margin), y = Math.floor(bounds.y - margin);
  const width = Math.ceil(bounds.width + margin * 2), height = Math.ceil(bounds.height + margin * 2);
  const used = [...new Set(items.flatMap(item => item.type === 'text' ? textLines(item).flatMap(line => preview(line, previews) ? [line.embed!] : []) : []))];
  const ids = new Map(used.map((source, i) => [source, i]));
  // Leave plenty of room under the file limit for ink; past this, previews keep only their text.
  let room = 5_000_000;
  const embeds = used.map((source, i) => {
    const { svg } = previews.get(source)!;
    const shown = svg.length <= room ? svg : svg.replace(/<image\b[^>]*\/>/g, '');
    room -= shown.length;
    return `<g id="embed-${i}">${shown}</g>`;
  });
  const data = {
    version: formatVersion,
    // Points are flat [x, y, pressure, …] lists; pressure is left out unless a pen supplied it.
    items: items.map(item => item.type === 'text' ? { ...item, x: round(item.x), y: round(item.y) } : {
      ...item, points: item.points.flatMap(([x, y, p]) => item.pressure ? [round(x), round(y), Math.round(p * 100) / 100] : [round(x), round(y)]),
    }),
    ...(used.length ? { embeds: used.map(source => ({ source, width: previews.get(source)!.width, height: previews.get(source)!.height })) } : {}),
  };
  const strokes = items.flatMap(item => item.type === 'stroke' ? [`<path d="${strokePath(item)}"${fillOf(item)}/>`] : []);
  const texts = items.flatMap(item => item.type === 'text' ? [writeText(item, measure, previews, ids)] : []);
  return new TextEncoder().encode([
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}">`,
    `<metadata id="${metadataId}">${xml(JSON.stringify(data))}</metadata>`,
    ...(embeds.length ? [`<defs fill="#322b2c">${embeds.join('')}</defs>`] : []),
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fffdfb"/>`,
    `<g fill="#322b2c" font-family="system-ui, sans-serif">`, ...texts, ...strokes, '</g>', '</svg>', '',
  ].join('\n'));
}

const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value));

function readItem(value: any): BoardItem | undefined {
  if (!value || typeof value.id !== 'string' || typeof value.color !== 'string' || !Object.hasOwn(boardColors, value.color) || !finite(value.size) || value.size <= 0) return;
  const { id, color, size } = value;
  if (value.type === 'text') {
    const { x, y, text } = value;
    return finite(x, y) && typeof text === 'string' ? { id, type: 'text', color, size, x, y, text } : undefined;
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
    const { embeds } = JSON.parse(parsed.getElementById(metadataId)?.textContent ?? '{}');
    if (Array.isArray(embeds)) embeds.forEach((value, i) => {
      const drawing = parsed.getElementById(`embed-${i}`);
      if (!drawing || typeof value?.source !== 'string' || !finite(value.width, value.height) || !(value.width > 0) || !(value.height > 0)) return;
      previews.set(value.source, { width: value.width, height: value.height, svg: drawing.innerHTML });
    });
  } catch { /* Previews are redrawn when the board is shown. */ }
  return previews;
}

const darkColors = new Map<string, string>([
  ['#fffdfb', '#171719'], ['#d8cfca', '#3b383d'], ['#e9e2dc', '#2c292e'], ['#f3d98b', '#6b5523'],
  ...Object.values(boardColors).map(({ light, dark }): [string, string] => [light, dark]),
]);

/** A saved board's picture in dark colours. Files always hold the light version. */
export function darkBoard(svg: string): string {
  return svg.replace(/<[^>]*>/g, tag => tag.replace(/\b(fill|stroke)="(#[\da-f]{6})"/g,
    (all, name, value) => darkColors.has(value) ? `${name}="${darkColors.get(value)}"` : all))
    // Diagrams draw in the current colour, which is black in a picture.
    .replace(/<svg\b/, `<svg color="${boardColors.ink.dark}"`);
}
