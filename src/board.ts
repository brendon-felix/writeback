import { getStroke } from 'perfect-freehand';

// A board is an ordinary SVG picture. Its <metadata> holds the editable
// strokes and text; the drawing around it is regenerated on every save.
export type BoardPoint = [x: number, y: number, pressure: number];
export type BoardStroke = { id: string; type: 'stroke'; color: 'ink'; size: number; pressure: boolean; points: BoardPoint[] };
export type BoardText = { id: string; type: 'text'; color: 'ink'; size: number; x: number; y: number; text: string };
export type BoardItem = BoardStroke | BoardText;
export type Bounds = { x: number; y: number; width: number; height: number };

export const boardSuffix = '.board.svg';
export const boardName = 'Untitled whiteboard';
export const lineHeight = 1.35;
const metadataId = 'writeback-board';
const formatVersion = 1;
const margin = 32;

export function isBoard(path?: string) { return /\.board\.svg$/i.test(path ?? ''); }
export const isBlank = (item: BoardItem) => item.type === 'text' && !item.text.trim();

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

export type MeasureLine = (line: string, size: number) => number;
const estimate: MeasureLine = (line, size) => [...line].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e7f ? 1 : .62), 0) * size;

export function textBounds(item: BoardText, measure: MeasureLine = estimate): Bounds {
  const lines = item.text.split('\n');
  return { x: item.x, y: item.y, width: Math.max(...lines.map(line => measure(line, item.size))), height: lines.length * item.size * lineHeight };
}

export function boardBounds(items: readonly BoardItem[], measure?: MeasureLine): Bounds | undefined {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  const add = (x: number, y: number) => {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  };
  for (const item of items) {
    if (isBlank(item)) continue;
    if (item.type === 'stroke') {
      for (const [x, y] of item.points) { add(x - item.size, y - item.size); add(x + item.size, y + item.size); }
    } else {
      const { x, y, width, height } = textBounds(item, measure);
      add(x, y); add(x + width, y + height);
    }
  }
  return left === Infinity ? undefined : { x: left, y: top, width: right - left, height: bottom - top };
}

function xml(text: string) {
  // Pasted text can hold characters that XML cannot represent, even escaped.
  return text.replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function writeBoard(all: readonly BoardItem[], measure?: MeasureLine): Uint8Array {
  const items = all.filter(item => !isBlank(item));
  const bounds = boardBounds(items, measure) ?? { x: 0, y: 0, width: 640, height: 400 };
  const x = Math.floor(bounds.x - margin), y = Math.floor(bounds.y - margin);
  const width = Math.ceil(bounds.width + margin * 2), height = Math.ceil(bounds.height + margin * 2);
  const data = {
    version: formatVersion,
    // Points are flat [x, y, pressure, …] lists; pressure is left out unless a pen supplied it.
    items: items.map(item => item.type === 'text' ? { ...item, x: round(item.x), y: round(item.y) } : {
      ...item, points: item.points.flatMap(([x, y, p]) => item.pressure ? [round(x), round(y), Math.round(p * 100) / 100] : [round(x), round(y)]),
    }),
  };
  const strokes = items.flatMap(item => item.type === 'stroke' ? [`<path d="${strokePath(item)}"/>`] : []);
  const texts = items.flatMap(item => item.type === 'text' ? [
    `<text xml:space="preserve" font-size="${item.size}">${item.text.split('\n').map((line, i) =>
      `<tspan x="${round(item.x)}" y="${round(item.y + (i * lineHeight + 1.03) * item.size)}">${xml(line)}</tspan>`).join('')}</text>`,
  ] : []);
  return new TextEncoder().encode([
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}">`,
    `<metadata id="${metadataId}">${xml(JSON.stringify(data))}</metadata>`,
    `<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#fffdfb"/>`,
    `<g fill="#322b2c" font-family="system-ui, sans-serif">`, ...strokes, ...texts, '</g>', '</svg>', '',
  ].join('\n'));
}

const finite = (...values: unknown[]) => values.every(value => typeof value === 'number' && Number.isFinite(value));

function readItem(value: any): BoardItem | undefined {
  if (!value || typeof value.id !== 'string' || value.color !== 'ink' || !finite(value.size) || value.size <= 0) return;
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
