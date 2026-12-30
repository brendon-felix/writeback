import { getStroke } from 'perfect-freehand';
import { cutDashes, discPath, outlineMarks, placeDots } from './board-dots';
import { boardColors, highlightColors, type BoardColor } from './board-picture';
import { anchorPoint, headPath, lineInside, lineOutline, linePath, lineTouches } from './board-lines';
import { inkWidth } from './pen-ink';
import { embedKind, embedPicture, loneEmbed, shareLines, shownRuns, sizeEmbed, textLines, textRows, type EmbedKind, type MeasureText, type TextLine, type TextRow } from './board-text';

export type { MeasureText } from './board-text';
export { boardColors, colorStyle, darkBoard, isBoard, type BoardColor } from './board-picture';

// A board is an ordinary SVG picture. Its <metadata> holds the editable
// strokes and text; the drawing around it is regenerated on every save.
export const inkPatterns = ['solid', 'dashed', 'dotted'] as const;
export type InkPattern = (typeof inkPatterns)[number];
/** Solid ink has no pattern at all. */
export type Pattern = Exclude<InkPattern, 'solid'>;
export type BoardPoint = [x: number, y: number, pressure: number];
/** `pressure` means the points say how thick the ink is, from a pen's pressure or the speed of the hand. Older strokes without it get theirs from the distance between points. */
export type BoardStroke = { id: string; type: 'stroke'; color: BoardColor; size: number; pressure: boolean; points: BoardPoint[]; pattern?: Pattern };
/** Text wraps at `width` if it has one. `height` is only for a lone box, such as a note, which scrolls if it holds more. */
export type BoardText = { id: string; type: 'text'; color: BoardColor; size: number; x: number; y: number; text: string; width?: number; height?: number; rotation?: number };
export type Point = { x: number; y: number };
export const shapeKinds = ['rectangle', 'rounded', 'ellipse', 'diamond', 'triangle'] as const;
export type ShapeKind = (typeof shapeKinds)[number];
/** The frame runs along the middle of the outline, so half of `size` lies outside it. `rotation`, here and on text, is in degrees clockwise about the middle of the frame, which is itself kept unrotated. Strokes and lines turn their points instead. */
export type BoardShape = { id: string; type: 'shape'; kind: ShapeKind; color: BoardColor; size: number; filled: boolean; x: number; y: number; width: number; height: number; rotation?: number; pattern?: Pattern };
export const sides = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof sides)[number];
/** A place on another item's edge: `at` runs from 0 to 1, left to right or top to bottom. `turn` is how far that item was rotated when last seen, which decides the way a line leaves it. */
export type Anchor = { id: string; side: Side; at: number; turn?: number };
export const lineRoutes = ['straight', 'elbow', 'curve'] as const;
export type LineRoute = (typeof lineRoutes)[number];
/** A line through two or more nodes. An attached end keeps its anchor, and its node is where that anchor last was. */
export type BoardLine = { id: string; type: 'line'; route: LineRoute; color: BoardColor; size: number; nodes: Point[]; tail: boolean; head: boolean; from?: Anchor; to?: Anchor; pattern?: Pattern };
export type BoardItem = BoardStroke | BoardText | BoardShape | BoardLine;
/** How an embed last looked, by its source. It gives the saved picture something to show and is redrawn while the board is open. */
export type EmbedPreview = { width: number; height: number; svg: string; /** Drawn by an older version or at another size, so worth saving again. */ stale?: boolean; /** Only measured so far. */ rough?: boolean };
export type Previews = ReadonlyMap<string, EmbedPreview>;
export type Bounds = { x: number; y: number; width: number; height: number };

export const boardSuffix = '.board.svg';
export const boardName = 'Untitled whiteboard';
/** The size of new text. One line of it is 27 pixels tall, which is also the grid's step. */
export const textSize = 20;
export const lineHeight = 1.35;
export const codeScale = .9;
const metadataId = 'writeback-board';
const formatVersion = 1;
/** Raise this when embeds are drawn better, so boards replace their saved previews when next opened. */
const previewVersion = 2;
const margin = 32;

export const isBlank = (item: BoardItem) => item.type === 'text' && textLines(item).every(line => !shownRuns(line).some(run => run.text.trim()));

const round = (value: number) => Math.round(value * 10) / 10;
/** Outlines need more detail, since thin ink is less than a pixel wide. */
const fine = (value: number) => Math.round(value * 100) / 100;

/** Half the width of the ink at a point. */
export const inkRadius = ({ size, pressure }: BoardStroke, value: number) => size / 2 * (pressure ? inkWidth(value) : 1);

/** How fast ink can narrow along a stroke: this much of its radius for each pixel. */
const narrowing = .3;
type InkSpot = Point & { r: number };

/**
 * A pen rests as it lands and lifts, which would leave a blob on the end of a line. Hold
 * each end to the width of the line beside it, the more so the further the line goes on.
 * A dot goes nowhere, so it keeps all its ink.
 */
function trimEnd(spots: InkSpot[]) {
  let along = 0, widest = spots[0].r;
  const far = spots.map((spot, i) => along += i ? Math.hypot(spot.x - spots[i - 1].x, spot.y - spots[i - 1].y) : 0);
  spots.forEach((spot, i) => { if (far[i] <= widest) widest = Math.max(widest, spot.r); });
  const end = widest * 1.5, reach = Math.max(...spots.map(spot => Math.hypot(spot.x - spots[0].x, spot.y - spots[0].y)));
  const share = Math.max(0, Math.min(1, (reach - end) / (widest * 2)));
  const beside = Math.max(0, ...spots.filter((_, i) => far[i] >= end && far[i] <= widest * 4).map(({ r }) => r));
  if (!share || !beside) return;
  spots.forEach((spot, i) => { if (far[i] < end && spot.r > beside) spot.r += (beside - spot.r) * share; });
}

/**
 * The middle of a pen's ink and how far it reaches there. Readings in one place leave
 * the widest mark any of them made, and it narrows gradually to either side, so a pause
 * swells the line without a neck.
 */
function inkSpots(stroke: BoardStroke): InkSpot[] {
  return thinned(easedSpots(stroke));
}

function easedSpots(stroke: BoardStroke): InkSpot[] {
  const spots: InkSpot[] = [], { points } = stroke;
  let at: Point | undefined;
  points.forEach(([x, y, value], i) => {
    // Follow slightly behind the hand to steady it, but always reach the tip.
    at = at && i < points.length - 1 ? { x: at.x + (x - at.x) * .66, y: at.y + (y - at.y) * .66 } : { x, y };
    spots.push({ ...at, r: Math.max(.25, inkRadius(stroke, value)) });
  });
  trimEnd(spots);
  trimEnd(spots.reverse());
  spots.reverse();
  const ease = (i: number, from: number) => { spots[i].r = Math.max(spots[i].r, spots[from].r - narrowing * Math.hypot(spots[i].x - spots[from].x, spots[i].y - spots[from].y)); };
  for (let i = 1; i < spots.length; i++) ease(i, i - 1);
  for (let i = spots.length - 2; i >= 0; i--) ease(i, i + 1);
  return spots;
}

/** Directions between readings that nearly touch are only noise. */
function thinned(spots: readonly InkSpot[]): InkSpot[] {
  const kept: InkSpot[] = [];
  spots.forEach((spot, i) => {
    const last = kept.at(-1), near = !!last && Math.hypot(spot.x - last.x, spot.y - last.y) < Math.max(.2, spot.r * .15);
    if (!near) kept.push(spot);
    else if (i === spots.length - 1) { if (kept.length > 1) kept[kept.length - 1] = spot; else last!.r = Math.max(last!.r, spot.r); }
  });
  return kept;
}

/** How far the ink reaches around the tip of a stroke. */
export const tipRadius = (stroke: BoardStroke) => stroke.pattern === 'dotted' ? inkRadius(stroke, stroke.points.at(-1)![2]) : inkSpots(stroke).at(-1)!.r;

/**
 * Outlines around ink of varying width, with round ends. Where it turns tighter than it is
 * wide, one outline would fold over itself and leave holes, so another starts there.
 */
function inkOutlines(spots: readonly InkSpot[]): number[][][] {
  const arc = ({ x, y, r }: InkSpot, from: number, by: number) => {
    const steps = Math.max(2, Math.ceil(Math.abs(by) / (Math.PI / 8)));
    return Array.from({ length: steps + 1 }, (_, i) => [x + r * Math.cos(from + by * i / steps), y + r * Math.sin(from + by * i / steps)]);
  };
  if (spots.length === 1) return [arc(spots[0], 0, Math.PI * 2).slice(1).map(([x, y]) => [x, y])];
  const legs = spots.slice(1).map((spot, i) => Math.atan2(spot.y - spots[i].y, spot.x - spots[i].x));
  const side = ({ x, y, r }: InkSpot, way: number, hand: number) => [x - Math.sin(way) * r * hand, y + Math.cos(way) * r * hand];
  const outlines: number[][][] = [];
  let left: number[][] = [], right: number[][] = [], start = 0;
  const close = (end: number) => {
    // Both ends turn the same way as the sides, so that overlaps stay filled.
    outlines.push([...right, ...arc(spots[end], legs[end - 1] - Math.PI / 2, Math.PI).slice(1, -1), ...left.reverse(), ...arc(spots[start], legs[start] + Math.PI / 2, Math.PI).slice(1, -1)]);
  };
  const open = (i: number) => { start = i; left = [side(spots[i], legs[i], 1)]; right = [side(spots[i], legs[i], -1)]; };
  open(0);
  for (let i = 1; i < spots.length; i++) {
    const way = legs[i - 1], ahead = legs[i];
    if (ahead !== undefined) {
      const turn = Math.atan2(Math.sin(ahead - way), Math.cos(ahead - way)), mid = way + turn / 2;
      const room = Math.min(Math.hypot(spots[i].x - spots[i - 1].x, spots[i].y - spots[i - 1].y), Math.hypot(spots[i + 1].x - spots[i].x, spots[i + 1].y - spots[i].y));
      if (Math.abs(turn) < 1 && Math.tan(Math.abs(turn) / 2) * spots[i].r < room * .5) {
        left.push(side(spots[i], mid, 1)); right.push(side(spots[i], mid, -1));
        continue;
      }
    }
    left.push(side(spots[i], way, 1)); right.push(side(spots[i], way, -1));
    close(i);
    if (ahead !== undefined) open(i);
  }
  return outlines;
}

/** Join the midpoints of an outline with quadratic curves. */
function smooth(outline: number[][]): string {
  const mid = (i: number) => {
    const [ax, ay] = outline[i], [bx, by] = outline[(i + 1) % outline.length];
    return `${fine((ax + bx) / 2)} ${fine((ay + by) / 2)}`;
  };
  return `M${mid(outline.length - 1)}${outline.map(([x, y], i) => `Q${fine(x)} ${fine(y)} ${mid(i)}`).join('')}Z`;
}

const outlines = new WeakMap<BoardStroke, string>();
export function strokePath(stroke: BoardStroke): string {
  const known = outlines.get(stroke);
  if (known) return known;
  if (stroke.pattern === 'dotted') {
    const dots = discPath(placeDots(stroke.points.map(([x, y, value]) => ({ x, y, r: Math.max(.25, inkRadius(stroke, value)) }))));
    outlines.set(stroke, dots);
    return dots;
  }
  const drawn = stroke.pattern ? cutDashes(easedSpots(stroke), stroke.size).flatMap(dash => inkOutlines(thinned(dash))) : stroke.pressure ? inkOutlines(inkSpots(stroke)) : [getStroke(stroke.points, {
    // `last` keeps the tip under the pen while drawing, rather than trailing behind it.
    size: stroke.size, thinning: .55, smoothing: .5, streamline: .4, simulatePressure: true, last: true,
  })];
  const path = drawn.map(outline => outline.length ? smooth(outline) : '').join('');
  outlines.set(stroke, path);
  return path;
}

const cornerRadius = ({ width, height }: BoardShape) => Math.min(16, width / 4, height / 4);

/** The corners of a shape's outline as it lies on the board, with enough of them on curves to look smooth. */
export function shapeOutline(shape: BoardShape): Point[] {
  const outline = uprightOutline(shape), { rotation } = shape;
  return rotation ? outline.map(point => rotatePoint(point, middle(shape), rotation)) : outline;
}

function uprightOutline(shape: BoardShape): Point[] {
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

/** A shape's outline before it is rotated, which is left to a transform. */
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
  return `M${uprightOutline(shape).map(point => `${round(point.x)} ${round(point.y)}`).join('L')}Z`;
}

const markedOutlines = new WeakMap<BoardShape, string>();
/** The outline of a dotted or dashed shape before it is rotated, to be stroked with round caps. */
export function shapeMarks(shape: BoardShape): string {
  let marks = markedOutlines.get(shape);
  if (marks === undefined) {
    const outline = uprightOutline(shape);
    markedOutlines.set(shape, marks = outlineMarks(shape.pattern!, [...outline, outline[0]], shape.size, shape.kind !== 'ellipse' && shape.kind !== 'rounded'));
  }
  return marks;
}

/** Make ink solid, dotted or dashed. Text is none of them. */
export function setPattern(item: BoardItem, pattern: InkPattern): BoardItem {
  if (item.type === 'text') return item;
  const { pattern: old, ...solid } = item;
  return pattern === 'solid' ? solid : { ...solid, pattern };
}

const estimate: MeasureText = (text, size) => [...text].reduce((width, char) => width + (char.codePointAt(0)! > 0x2e7f ? 1 : .62), 0) * size;

const noPreviews: Previews = new Map();
const usualSize = 20;
export const minTextSize = 8, maxTextSize = 400;
/** The space above and below an embed, which doesn't grow with a picture. */
const embedPad = 8;
const minPicture = 16, maxPicture = { width: 1920, height: 1440 };

/** How a text item takes a new size. Only `text` rewraps; the rest are lone embeds. */
export function resizeKind(item: BoardText): EmbedKind | 'fixed' | 'text' {
  const lone = loneEmbed(item);
  return lone ? embedKind(lone) : 'text';
}

/** Whether a handle makes what is in the frame larger or smaller, rather than giving it more or less room. */
export function handleScales(items: readonly BoardItem[], { x, y }: Point): boolean {
  const [item] = items;
  // Items in a group grow together. A shape alone is only a box, whose outline keeps its thickness.
  if (items.length !== 1 || item.type !== 'text') return items.length !== 1 || item.type !== 'shape';
  const kind = resizeKind(item);
  return kind === 'picture' || kind === 'text' && !!x && !!y;
}

const boxHeight = (item: BoardText) => item.height && resizeKind(item) === 'box' ? item.height : undefined;
const keyOf = (source: string, size?: number, width?: number, height?: number) => {
  const prefix = `${size ?? ''}${width || height ? `:${width ?? ''}:${height ?? ''}` : ''}`;
  return prefix ? `${prefix}|${source}` : source;
};
const ownSize = (line: TextLine, { size }: BoardText) => line.rich && size !== usualSize ? size : undefined;
/** Rendered Markdown grows with its text, and any embed can be held to a width or height, so each has a preview of its own. */
export const previewKey = (line: TextLine, item: BoardText) => keyOf(line.embed!, ownSize(line, item), item.width, boxHeight(item));

function preview(line: TextLine, item: BoardText, previews: Previews): EmbedPreview | undefined {
  if (line.embed === undefined) return;
  const key = previewKey(line, item), known = previews.get(key);
  if (known && !known.rough) return known;
  // Until this size has been drawn, adapt another.
  const picture = line.rich ? undefined : embedPicture(line.embed), plain = picture && sizeEmbed(line.embed);
  let found: EmbedPreview | undefined, foundSize = usualSize;
  for (const [other, drawn] of previews) {
    if (drawn.rough) continue;
    const start = picture ? other.indexOf('![') : other.length - line.embed.length;
    const source = other.slice(start), prefix = /^([\d.]*)(?::([\d.]*):[\d.]*)?\|$/.exec(other.slice(0, start));
    if (start < 0 || start && !prefix || (picture ? sizeEmbed(source) !== plain : source !== line.embed)) continue;
    found = drawn;
    foundSize = Number(prefix?.[1]) || usualSize;
    if (Number(prefix?.[2] ?? 0) === (item.width ?? 0)) break;
  }
  if (!found) return known;
  let { width, height } = found, scale = line.rich ? item.size / foundSize : 1;
  if (picture) {
    width = Math.min(picture.width ?? width, item.width ?? Infinity);
    scale = width / found.width;
    height = (picture.width && picture.height ? width * picture.height / picture.width : (height - embedPad) * scale) + embedPad;
  } else if (line.rich) { width *= scale; height *= scale; }
  else if (item.width && embedKind(line) === 'picture') { scale = item.width / width; width = item.width; height *= scale; }
  else { width = item.width ?? width; height = boxHeight(item) ?? height; }
  if (known) ({ width, height } = known);
  return { width, height, svg: scale === 1 ? found.svg : `<g transform="scale(${scale})">${found.svg}</g>`, stale: true };
}
const sourceRows = (line: TextLine) => line.rich ? line.embed!.split('\n') : undefined;
const rowTall = ({ line }: TextRow, item: BoardText, previews: Previews) => preview(line, item, previews)?.height ?? line.scale * item.size * lineHeight * (sourceRows(line)?.length ?? 1);

function rowWidth({ line, pieces }: TextRow, item: BoardText, measure: MeasureText, previews: Previews) {
  const embed = preview(line, item, previews);
  if (embed) return embed.width;
  const source = sourceRows(line);
  if (source) return Math.max(...source.map(row => measure(row, item.size, {})));
  return (line.embed === undefined ? pieces : shownRuns(line).map(run => ({ run, text: run.text })))
    .reduce((width, { run, text }) => width + measure(text, item.size * line.scale, run.style), 0);
}

/** The room left and right of text, like that which its line height leaves above capitals and below the baseline. */
export const sidePad = .3;
/** How far an item's frame reaches past each side of its text. Lone embeds have none. */
export const textPad = (item: BoardText) => resizeKind(item) !== 'text' ? 0
  : item.size * sidePad * Math.max(...textLines(item).map(line => line.embed === undefined ? line.scale : 1));

/** The frame around a text item. Its `x` and `width` are those of the text itself, inside the padding. */
export function textBounds(item: BoardText, measure: MeasureText = estimate, previews = noPreviews): Bounds {
  const rows = textRows(item, measure), pad = textPad(item);
  return { x: item.x - pad, y: item.y, width: (item.width ?? Math.max(...rows.map(row => rowWidth(row, item, measure, previews)))) + pad * 2,
    height: rows.reduce((height, row) => height + rowTall(row, item, previews), 0) };
}

/** Whether every embed in an item has been drawn, so its size is known. */
export const isDrawn = (item: BoardText, previews: Previews) => textLines(item).every(line => line.embed === undefined || line.rich || !!preview(line, item, previews));

/** The place in the source nearest a point on the formatted text. */
export function textOffset(item: BoardText, x: number, y: number, measure: MeasureText = estimate, previews = noPreviews): number {
  const rows = textRows(item, measure);
  let bottom = item.y;
  const row = rows.find(row => y < (bottom += rowTall(row, item, previews))) ?? rows[rows.length - 1], { line, pieces } = row;
  if (line.embed !== undefined) return line.to;
  const offset = ({ run, start }: (typeof pieces)[number], column: number) => start + column === run.text.length ? run.to : Math.min(run.to, run.from + start + column);
  let left = item.x + row.indent;
  for (const piece of pieces) {
    const { run, text } = piece, width = (length: number) => measure(text.slice(0, length), item.size * line.scale, run.style);
    if (x < left + width(text.length)) {
      let column = 0;
      while (column < text.length && left + (width(column) + width(column + 1)) / 2 < x) column++;
      return offset(piece, column);
    }
    left += width(text.length);
  }
  const last = pieces.at(-1);
  return last && rows[rows.indexOf(row) + 1]?.line === line ? offset(last, last.text.length) : line.to;
}

function extent(points: readonly Point[]): Bounds {
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { x, y } of points) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x); bottom = Math.max(bottom, y);
  }
  return { x: left, y: top, width: right - left, height: bottom - top };
}

/** Turn a point about another, in degrees clockwise. */
export function rotatePoint({ x, y }: Point, about: Point, degrees: number): Point {
  if (!degrees) return { x, y };
  // Quarter turns are exact.
  const angle = degrees * Math.PI / 180, exact = degrees % 90 ? (value: number) => value : Math.round;
  const cos = exact(Math.cos(angle)), sin = exact(Math.sin(angle)), dx = x - about.x, dy = y - about.y;
  return { x: about.x + dx * cos - dy * sin, y: about.y + dx * sin + dy * cos };
}

export const middle = ({ x, y, width, height }: Bounds): Point => ({ x: x + width / 2, y: y + height / 2 });
export const rotationOf = (item: BoardItem) => item.type === 'text' || item.type === 'shape' ? item.rotation ?? 0 : 0;

/** An angle from 0 up to 360, without the crumbs that adding angles leaves. */
const wrapAngle = (degrees: number) => Math.round((degrees % 360 + 360) % 360 * 1000) / 1000 % 360;

/** Leave a rotation or turn of 0 out altogether. */
function setAngle<K extends 'rotation' | 'turn', T extends { [key in K]?: number }>(value: T, key: K, degrees: number): T {
  const next = { ...value }, angle = wrapAngle(degrees);
  if (angle) next[key] = angle as T[K]; else delete next[key];
  return next;
}

/** The corners of a frame turned about its middle, clockwise from what was the top left. */
export function frameCorners(box: Bounds, degrees = 0): Point[] {
  const { x, y, width, height } = box, about = middle(box);
  return [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }].map(point => rotatePoint(point, about, degrees));
}

const extents = new WeakMap<BoardItem, Bounds>();
/** The box an item is laid out in before it is rotated, leaving out the thickness of its ink. */
export function itemFrame(item: BoardItem, measure?: MeasureText, previews?: Previews): Bounds {
  if (item.type === 'text') return textBounds(item, measure, previews);
  if (item.type === 'shape') return { x: item.x, y: item.y, width: item.width, height: item.height };
  let box = extents.get(item);
  if (!box) extents.set(item, box = extent(item.type === 'line' ? lineOutline(item) : item.points.map(([x, y]) => ({ x, y }))));
  return box;
}

/** The upright box around an item as it lies on the board, leaving out the thickness of its ink. */
export function itemBounds(item: BoardItem, measure?: MeasureText, previews?: Previews): Bounds {
  const frame = itemFrame(item, measure, previews), rotation = rotationOf(item);
  if (!rotation) return frame;
  if (item.type !== 'shape') return extent(frameCorners(frame, rotation));
  if (item.kind !== 'ellipse') return extent(shapeOutline(item));
  const { x, y } = middle(frame), across = rotatePoint({ x: frame.width / 2, y: 0 }, { x: 0, y: 0 }, rotation), down = rotatePoint({ x: 0, y: frame.height / 2 }, { x: 0, y: 0 }, rotation);
  const rx = Math.hypot(across.x, down.x), ry = Math.hypot(across.y, down.y);
  return { x: x - rx, y: y - ry, width: rx * 2, height: ry * 2 };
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
      const { x, y, width, height } = itemBounds(item, measure, previews);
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
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(1, reach)));
  const { points } = stroke;
  for (let step = 0; step <= steps; step++) {
    const x = a.x + (b.x - a.x) * step / steps, y = a.y + (b.y - a.y) * step / steps;
    for (let i = 0; i < points.length; i++) {
      const [px, py] = points[i], [qx, qy] = points[Math.min(i + 1, points.length - 1)];
      const dx = qx - px, dy = qy - py;
      const t = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(x - px - t * dx, y - py - t * dy) <= reach + inkRadius(stroke, Math.max(points[i][2], points[Math.min(i + 1, points.length - 1)][2]))) return true;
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

function rotateItem(item: BoardItem, degrees: number, about: Point, measure?: MeasureText, previews?: Previews): BoardItem {
  if (item.type === 'stroke') return { ...item, points: item.points.map(([x, y, p]): BoardPoint => { const to = rotatePoint({ x, y }, about, degrees); return [to.x, to.y, p]; }) };
  if (item.type === 'line') return { ...mapAnchors(item, anchor => setAngle(anchor, 'turn', (anchor.turn ?? 0) + degrees)), nodes: item.nodes.map(node => rotatePoint(node, about, degrees)) };
  const from = middle(itemFrame(item, measure, previews)), to = rotatePoint(from, about, degrees);
  const next = { ...setAngle<'rotation', BoardText | BoardShape>(item, 'rotation', rotationOf(item) + degrees), x: item.x + (to.x - from.x), y: item.y + (to.y - from.y) };
  if (item.type === 'text') shareLines(item, next as BoardText);
  return next;
}

/**
 * Turn the chosen items about a point. Lines come loose or go along as they do in `moveItems`.
 * An elbow line only runs level and upright, so its nodes turn and it finds a new way between them.
 */
export function rotateItems(items: readonly BoardItem[], ids: ReadonlySet<string>, degrees: number, about: Point, measure?: MeasureText, previews?: Previews): BoardItem[] {
  if (!wrapAngle(degrees)) return [...items];
  const turn = (item: BoardItem) => rotateItem(item, degrees, about, measure, previews);
  return items.map(item => {
    if (item.type !== 'line') return ids.has(item.id) ? turn(item) : item;
    if (ids.has(item.id)) return turn(mapAnchors(item, anchor => ids.has(anchor.id) ? anchor : undefined));
    return item.from && item.to && ids.has(item.from.id) && ids.has(item.to.id) ? turn(item) : item;
  });
}

/** Rounded up, so that text which just fitted still does. */
const tenth = (value: number) => Math.ceil(value * 10 - 1e-6) / 10;

/** The pictures in an item at the size they are shown, and the shape their labels ask for. */
const pictures = (item: BoardText, previews: Previews) => textLines(item).flatMap(line => {
  const picture = line.rich || line.embed === undefined ? undefined : embedPicture(line.embed);
  const width = picture && (preview(line, item, previews)?.width ?? picture.width);
  return width ? [{ line, width, height: picture.width && picture.height ? width * picture.height / picture.width : undefined }] : [];
});

/** Hold a scale to what every item can take, so that they keep their places. */
export function limitScale(items: readonly BoardItem[], scale: number, previews = noPreviews): number {
  let least = 0, most = Infinity;
  const allow = (value: number, low: number, high: number) => { least = Math.max(least, Math.min(1, low / value)); most = Math.min(most, Math.max(1, high / value)); };
  for (const item of items) {
    if (item.type !== 'text') continue;
    if (resizeKind(item) === 'text' || loneEmbed(item)?.rich) allow(item.size, minTextSize, maxTextSize);
    for (const { width, height } of pictures(item, previews)) {
      allow(width, minPicture, maxPicture.width);
      if (height) allow(height, minPicture, maxPicture.height);
    }
  }
  return Math.max(least, Math.min(most, scale));
}

/** Scale everything in a text item alike. Pictures keep their size in their source, as they do in notes. */
function scaleText(item: BoardText, scale: number, measure?: MeasureText, previews = noPreviews): BoardText {
  const kind = resizeKind(item), next = { ...item };
  if (kind === 'fixed') return next;
  if (kind === 'text' || loneEmbed(item)!.rich) {
    next.size = Math.max(minTextSize, Math.min(maxTextSize, item.size * scale));
    if (item.width) next.width = tenth(item.width * scale);
  }
  const found = pictures(item, previews);
  if (kind === 'picture' && found.length) { delete next.width; delete next.height; }
  for (const { line, width, height } of found.reverse()) {
    const size = (value: number, most: number) => Math.max(1, Math.min(most, Math.round(value * scale)));
    const source = sizeEmbed(line.embed!, size(width, maxPicture.width), height && size(height, maxPicture.height));
    next.text = next.text.slice(0, line.from) + next.text.slice(line.from, line.to).replace(line.embed!, () => source) + next.text.slice(line.to);
  }
  if (kind !== 'text' && !loneEmbed(item)!.rich && !found.length) {
    const box = textBounds(item, measure, previews);
    next.width = tenth(box.width * scale);
    if (kind === 'box') next.height = tenth((boxHeight(item) ?? preview(loneEmbed(item)!, item, previews)?.height ?? box.height) * scale);
  }
  shareLines(item, next);
  return next;
}

/** Drag an edge or corner of one text item from its old frame to a new size. Text rewraps, boxes stretch and pictures keep their proportions. */
export function resizeText(item: BoardText, { x, y }: Point, from: Bounds, to: { width: number; height: number }, measure?: MeasureText, previews = noPreviews): BoardText {
  const kind = resizeKind(item), whole = kind === 'picture' || kind === 'text' && !!x && !!y;
  let next: BoardText;
  if (whole) next = scaleText(item, limitScale([item], x ? to.width / from.width : to.height / from.height, previews), measure, previews);
  else {
    next = { ...item, width: tenth(Math.max(kind === 'text' ? item.size * 2 : 80, (x ? to.width : from.width) - textPad(item) * 2)) };
    if (kind === 'box' && y) next.height = tenth(Math.max(40, to.height - from.height + (preview(loneEmbed(item)!, item, previews)?.height ?? from.height)));
    shareLines(item, next);
  }
  // Keep the opposite side where it was, whatever size this came to.
  const { width, height } = textBounds(next, measure, previews);
  const place = (way: number, start: number, old: number, length: number) => way < 0 ? start + old - length : way || !whole ? start : start + (old - length) / 2;
  return { ...next, x: place(x, from.x, from.width, width) + textPad(next), y: place(y, from.y, from.height, height) };
}

function shiftBy<T extends BoardText | BoardShape>(item: T, dx: number, dy: number): T {
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return item;
  const next = moveItem(item, dx, dy);
  if (item.type === 'text') shareLines(item, next as BoardText);
  return next;
}

/** Shift an edited item so that its top left corner, as rotated, stays where it was. Its middle moves with its size, and it turns about that. */
export function keepCorner<T extends BoardText | BoardShape>(before: BoardText | BoardShape, after: T, measure?: MeasureText, previews?: Previews): T {
  const corner = (item: BoardText | BoardShape) => frameCorners(itemFrame(item, measure, previews), rotationOf(item))[0];
  const from = corner(before), to = corner(after);
  return shiftBy(after, from.x - to.x, from.y - to.y);
}

/** Drag an edge or corner of one item, with both frames in its own axes. The opposite side stays still on the board. */
export function resizeRotated<T extends BoardText | BoardShape>(item: T, handle: Point, from: Bounds, to: Bounds, measure?: MeasureText, previews?: Previews): T;
export function resizeRotated(item: BoardText | BoardShape, handle: Point, from: Bounds, to: Bounds, measure?: MeasureText, previews?: Previews): BoardText | BoardShape {
  const { rotation } = item;
  const next = item.type === 'text' ? resizeText(item, handle, from, to, measure, previews)
    : rotation ? { ...item, x: to.x, y: to.y, width: to.width, height: to.height } : resizeItem(item, from, to);
  if (!rotation) return next;
  // Whatever stayed still in the item's own axes has moved on the board only because the middle did, so any one point shows by how much.
  const was = rotatePoint(from, middle(from), rotation), is = rotatePoint(from, middle(itemFrame(next, measure, previews)), rotation);
  return shiftBy(next, was.x - is.x, was.y - is.y);
}

/** Fit an item to a new frame, given the frame it was in. Ink keeps its thickness. Rotated shapes can't shear, so they keep their proportions unless they lie square to the frame. */
export function resizeItem<T extends BoardItem>(item: T, from: Bounds, to: Bounds, measure?: MeasureText, previews?: Previews): T {
  const across = from.width ? to.width / from.width : 1, down = from.height ? to.height / from.height : 1;
  const mapX = (x: number) => to.x + (x - from.x) * across, mapY = (y: number) => to.y + (y - from.y) * down;
  if (item.type === 'stroke') return { ...item, points: item.points.map(([x, y, p]): BoardPoint => [mapX(x), mapY(y), p]) };
  if (item.type === 'line') return { ...item, nodes: item.nodes.map(({ x, y }) => ({ x: mapX(x), y: mapY(y) })) };
  if (item.rotation) {
    const { x, y } = middle(itemFrame(item, measure, previews)), least = Math.min(across, down), quarters = item.rotation / 90;
    const [wide, tall] = quarters % 1 ? [least, least] : quarters % 2 ? [down, across] : [across, down];
    const next: BoardText | BoardShape = item.type === 'text' ? scaleText(item, least, measure, previews) : { ...item, width: item.width * wide, height: item.height * tall };
    const now = middle(itemFrame(next, measure, previews));
    return shiftBy(next, mapX(x) - now.x, mapY(y) - now.y) as T;
  }
  const x = mapX(item.x), y = mapY(item.y);
  if (item.type === 'shape') return { ...item, x, y, width: item.width * across, height: item.height * down };
  return { ...scaleText(item, Math.min(across, down), measure, previews), x, y } as T;
}

/** Bring attached line ends to where their items are now, and let go of items that are gone. */
export function followAnchors(items: readonly BoardItem[], measure?: MeasureText, previews?: Previews): readonly BoardItem[] {
  if (!items.some(item => item.type === 'line' && (item.from || item.to))) return items;
  const targets = new Map(items.map(item => [item.id, item]));
  let changed = false;
  const next = items.map(item => {
    if (item.type !== 'line' || !item.from && !item.to) return item;
    const nodes = [...item.nodes];
    let moved = false, altered = false;
    const line = mapAnchors(item, (anchor, which) => {
      const target = targets.get(anchor.id);
      if (!target || target.type === 'line' || isBlank(target)) { altered = true; return; }
      const turn = rotationOf(target);
      const place = anchorPoint(itemFrame(target, measure, previews), target.type === 'shape' ? target.kind : 'rectangle', anchor, turn);
      const end = which === 'from' ? 0 : nodes.length - 1;
      if (Math.abs(place.x - nodes[end].x) > .05 || Math.abs(place.y - nodes[end].y) > .05) { nodes[end] = place; moved = true; }
      if ((anchor.turn ?? 0) === turn) return anchor;
      altered = true;
      return setAngle(anchor, 'turn', turn);
    });
    if (!moved && !altered) return item;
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

function spin(item: BoardText | BoardShape, box: Bounds) {
  const { x, y } = middle(box);
  return item.rotation ? ` transform="rotate(${item.rotation} ${fine(x)} ${fine(y)})"` : '';
}

function writeText(item: BoardText, measure: MeasureText = estimate, previews: Previews, ids: ReadonlyMap<string, number>) {
  let top = item.y;
  const behind: string[] = [], spans: string[] = [];
  for (const { line, indent, pieces } of textRows(item, measure)) {
    const embed = preview(line, item, previews);
    if (embed) {
      behind.push(`<use href="#embed-${ids.get(previewKey(line, item))}" x="${round(item.x)}" y="${round(top)}"${line.rich ? fillOf(item) : ''}/>`);
      top += embed.height;
      continue;
    }
    const size = item.size * line.scale;
    const source = sourceRows(line);
    if (source) {
      for (const row of source) {
        spans.push(`<tspan x="${round(item.x)}" y="${round(top + size * 1.03)}" font-size="${round(size)}">${xml(row)}</tspan>`);
        top += size * lineHeight;
      }
      continue;
    }
    let x = item.x + indent, first = true;
    for (const { run: { style, link }, text } of line.embed === undefined ? pieces : shownRuns(line).map(run => ({ run, text: run.text }))) {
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
  const drawn = `${behind.join('')}<text xml:space="preserve"${fillOf(item)}>${spans.join('')}</text>`;
  return item.rotation ? `<g${spin(item, textBounds(item, measure, previews))}>${drawn}</g>` : drawn;
}

/** Outlined ink names its colour even when black, so that the dark picture can change it. */
function writeInk(item: BoardStroke | BoardShape | BoardLine): string {
  if (item.type === 'stroke') return `<path d="${strokePath(item)}"${fillOf(item)}/>`;
  const color = boardColors[item.color].light, pen = `stroke="${color}" stroke-width="${item.size}"`;
  if (item.type === 'shape' && item.pattern) return (item.filled ? `<path d="${shapePath(item)}"${spin(item, item)} fill="${color}" fill-opacity="0.14"/>` : '')
    + `<path d="${shapeMarks(item)}"${spin(item, item)} fill="none" ${pen} stroke-linecap="round" stroke-linejoin="round"/>`;
  if (item.type === 'shape') return `<path d="${shapePath(item)}"${spin(item, item)} ${item.filled ? `fill="${color}" fill-opacity="0.14"` : 'fill="none"'} ${pen} stroke-linejoin="round"/>`;
  return [linePath(item), headPath(item)].filter(Boolean)
    .map(path => `<path d="${path}" fill="none" ${pen} stroke-linecap="round" stroke-linejoin="round"/>`).join('');
}

function saved(item: BoardItem) {
  if (item.type === 'text') return { ...item, x: round(item.x), y: round(item.y), ...(item.width ? { width: round(item.width) } : {}), ...(item.height ? { height: round(item.height) } : {}) };
  if (item.type === 'shape') return { ...item, x: round(item.x), y: round(item.y), width: round(item.width), height: round(item.height) };
  if (item.type === 'line') return mapAnchors({ ...item, nodes: item.nodes.map(({ x, y }) => ({ x: round(x), y: round(y) })) },
    anchor => ({ ...anchor, at: Math.round(anchor.at * 1e4) / 1e4 }));
  // Points are flat [x, y, pressure, …] lists; pressure is left out of older strokes that have none.
  return { ...item, points: item.points.flatMap(([x, y, p]) => item.pressure ? [round(x), round(y), Math.round(p * 100) / 100] : [round(x), round(y)]) };
}

export function writeBoard(all: readonly BoardItem[], measure?: MeasureText, previews = noPreviews): Uint8Array {
  const items = all.filter(item => !isBlank(item));
  const bounds = boardBounds(items, measure, previews) ?? { x: 0, y: 0, width: 640, height: 400 };
  const x = Math.floor(bounds.x - margin), y = Math.floor(bounds.y - margin);
  const width = Math.ceil(bounds.width + margin * 2), height = Math.ceil(bounds.height + margin * 2);
  const used = new Map<string, EmbedPreview & { source: string; size?: number; fit?: { width?: number; height?: number } }>();
  for (const item of items) if (item.type === 'text') for (const line of textLines(item)) {
    const shown = preview(line, item, previews), size = ownSize(line, item), { width } = item, height = boxHeight(item);
    if (shown) used.set(previewKey(line, item), { ...shown, source: line.embed!, ...(size ? { size } : {}), ...(width || height ? { fit: { width, height } } : {}) });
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
    ...(used.size ? { previews: [...used.values()].some(({ stale }) => stale) ? 1 : previewVersion, embeds: [...used.values()].map(({ source, width, height, size, fit }) => ({ source, width, height, ...(size ? { size } : {}), ...(fit ? { fit } : {}) })) } : {}),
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

const isAnchor = (value: any) => value === undefined || !!value && typeof value.id === 'string' && sides.includes(value.side) && finite(value.at) && value.at >= 0 && value.at <= 1 && (value.turn === undefined || finite(value.turn));

function readItem(value: any): BoardItem | undefined {
  if (!value || typeof value.id !== 'string' || typeof value.color !== 'string' || !Object.hasOwn(boardColors, value.color) || !finite(value.size) || value.size <= 0) return;
  const { id, color, size } = value;
  if ((value.type === 'text' || value.type === 'shape') && value.rotation !== undefined && !finite(value.rotation)) return;
  const angle = wrapAngle(value.rotation ?? 0), rotation = angle ? { rotation: angle } : {};
  if (value.type === 'text') {
    const { x, y, text, width, height } = value;
    if (!finite(x, y) || typeof text !== 'string' || ![width, height].every(side => side === undefined || finite(side) && side > 0)) return;
    return { id, type: 'text', color, size, x, y, text, ...(width ? { width } : {}), ...(height ? { height } : {}), ...rotation };
  }
  // Dotted ink was first saved as a flag of its own.
  if (value.dotted !== undefined && value.dotted !== true) return;
  const marks: Pattern | undefined = value.pattern ?? (value.dotted && 'dotted');
  if (value.pattern === null || marks !== undefined && marks !== 'dotted' && marks !== 'dashed') return;
  const pattern: { pattern?: Pattern } = marks ? { pattern: marks } : {};
  if (value.type === 'shape') {
    const { kind, filled, x, y, width, height } = value;
    return shapeKinds.includes(kind) && typeof filled === 'boolean' && finite(x, y, width, height) && width >= 0 && height >= 0
      ? { id, type: 'shape', kind, color, size, filled, x, y, width, height, ...rotation, ...pattern } : undefined;
  }
  if (value.type === 'line') {
    const { route, nodes, tail, head, from, to } = value;
    if (!lineRoutes.includes(route) || typeof tail !== 'boolean' || typeof head !== 'boolean' || !isAnchor(from) || !isAnchor(to)
      || !Array.isArray(nodes) || nodes.length < 2 || !nodes.every(node => finite(node?.x, node?.y))) return;
    return mapAnchors({ id, type: 'line', route, color, size, nodes: nodes.map(({ x, y }) => ({ x, y })), tail, head, from, to, ...pattern },
      ({ id, side, at, turn }) => setAngle({ id, side, at } as Anchor, 'turn', turn ?? 0));
  }
  const { pressure, points: flat } = value;
  const step = pressure ? 3 : 2;
  if (value.type !== 'stroke' || typeof pressure !== 'boolean' || !Array.isArray(flat) || !flat.length || flat.length % step || !flat.every(n => finite(n))) return;
  const points: BoardPoint[] = [];
  for (let i = 0; i < flat.length; i += step) points.push([flat[i], flat[i + 1], pressure ? flat[i + 2] : .5]);
  return { id, type: 'stroke', color, size, pressure, points, ...pattern };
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
      const side = (value: unknown) => finite(value) && value as number > 0 ? value as number : undefined;
      previews.set(keyOf(value.source, side(value.size), side(value.fit?.width), side(value.fit?.height)), { width: value.width, height: value.height, svg: drawing.innerHTML, ...(drawn === previewVersion ? {} : { stale: true }) });
    });
  } catch { /* Previews are redrawn when the board is shown. */ }
  return previews;
}
