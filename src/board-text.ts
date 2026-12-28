import { Autolink, parser, Strikethrough, Table } from '@lezer/markdown';
import type { Element } from '@lezer/markdown';
import { attachmentSpec } from './attachment-preview';
import { webLink } from './html-preview';
import { imageSpec } from './image-preview';
import { highlightColor, markdownExtras } from './markdown-extras';
import { wikiMarkdown } from './preview';
import { relativeLink, wikiTarget } from './preview-widgets';
import { alternateTasks, taskStatus, type TaskStatus } from './tasks';
import { providerEmbed } from './web-embed';

// Board text is Markdown source. Simple lines are drawn by the board, one for one.
// Blocks (code, maths, tables, quotes and callouts) go through the note renderer whole.
export type TextStyle = { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; highlight?: boolean | string };
export type TextLink = { web: string } | { tag: string } | { note: string; heading?: string; relative?: boolean };
/** `mark` runs are syntax: shown while editing, hidden otherwise. */
export type TextRun = { from: number; to: number; text: string; style: TextStyle; mark?: boolean; link?: TextLink; task?: { status: TaskStatus; at: number } };
/** `embed` is source for the note renderer: a file embed or, when `rich`, a Markdown block. An `object` is dragged rather than selected as text. */
export type TextLine = { from: number; to: number; scale: number; runs: TextRun[]; embed?: string; rich?: boolean; object?: boolean };

const wikiEmbed = /^!\[\[([^\[\]]+)\]\]$/;
const markdownEmbed = /^!\[((?:\\.|[^\]\\])*)\]\((?:<([^<>]+)>|((?:[^\s()\\]|\([^\s()]*\))+))(?:\s+"[^"]*")?\)$/;

/** What `![[file#part|label]]` or `![label](file)` points at, or nothing if this isn't an embed. */
export function embedTarget(source: string): { target: string; part?: string; label: string; wiki: boolean; remote: boolean } | undefined {
  const wiki = wikiEmbed.exec(source);
  const markdown = wiki ? null : markdownEmbed.exec(source);
  if (!wiki && !markdown) return;
  const [address, label = ''] = wiki ? wiki[1].replace(/\\\|/g, '|').split(/\|(.*)/s) : [markdown![2] ?? markdown![3], markdown![1]];
  const hash = address.indexOf('#');
  let target = (hash < 0 ? address : address.slice(0, hash)).trim();
  let part = hash < 0 ? undefined : address.slice(hash + 1).trim() || undefined;
  const remote = !wiki && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target);
  if (!wiki && !remote) {
    try { target = decodeURIComponent(target); part = part && decodeURIComponent(part); } catch { return; }
  }
  return target ? { target, part, label: label.trim(), wiki: !!wiki, remote } : undefined;
}

/** An embed line's picture, with the size its label asks for, or nothing if it isn't a local picture. */
export function embedPicture(source: string): { width?: number; height?: number } | undefined {
  const embed = embedTarget(source);
  return embed && !embed.remote ? imageSpec(embed.target.replaceAll('#', '_'), embed.label, true) : undefined;
}

/** Write a picture's size into its embed as `|300` or `|300x200`, or take it out. The label and everything else stay as written. */
export function sizeEmbed(source: string, width?: number, height?: number): string {
  const markdown = markdownEmbed.exec(source), pipe = source.indexOf('|');
  const from = markdown ? 2 : pipe < 0 ? source.length - 2 : pipe - (source[pipe - 1] === '\\' ? 1 : 0), to = markdown ? 2 + markdown[1].length : source.length - 2;
  const label = source.slice(from, to), old = (markdown ? /(^|\\?\|)\s*[1-9]\d{0,3}(?:x[1-9]\d{0,3})?\s*$/i : /(\\?\|)\s*[1-9]\d{0,3}(?:x[1-9]\d{0,3})?\s*$/i).exec(label);
  const rest = old ? label.slice(0, old.index) : label;
  const size = width ? `${old?.[1] ?? (markdown && !rest ? '' : '|')}${width}${height ? `x${height}` : ''}` : '';
  return source.slice(0, from) + rest + size + source.slice(to);
}

/** How an embed takes a new size: a `picture` keeps its proportions, a `box` stretches freely and a `bar` only gets wider. */
export type EmbedKind = 'picture' | 'box' | 'bar';
const kinds = new WeakMap<TextLine, EmbedKind | 'fixed'>();
export function embedKind(line: TextLine): EmbedKind | 'fixed' {
  let kind = kinds.get(line);
  if (kind) return kind;
  const embed = line.embed === undefined || line.rich ? undefined : embedTarget(line.embed);
  if (!embed) kind = line.object ? 'picture' : 'fixed'; // Equations and diagrams.
  else if (embed.remote) kind = providerEmbed(embed.target, embed.label) ? 'box' : 'fixed';
  else if (embedPicture(line.embed!)) kind = 'picture';
  else {
    const file = attachmentSpec(embed.target.replaceAll('#', '_'), '')?.kind;
    kind = file === 'video' || file === 'canvas' ? 'picture' : file === 'audio' ? 'bar' : file || embed.wiki ? 'box' : 'fixed';
  }
  kinds.set(line, kind);
  return kind;
}

const headingScale = [2, 1.5, 1.25, 1.1, 1, 1];
const inline = parser.configure([Table, alternateTasks, Strikethrough, Autolink, wikiMarkdown, markdownExtras]);
const styles: Record<string, TextStyle> = {
  StrongEmphasis: { bold: true }, Emphasis: { italic: true }, Strikethrough: { strike: true },
  InlineCode: { code: true },
};
const marks = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'HighlightMark']);

const linkTarget = (url: string) => url.replace(/^<|>$/g, '').replace(/\\([()])/g, '$1');

function readLine(source: string, start: number): TextLine {
  const embed = source.trim();
  if (embed.startsWith('![') && embedTarget(embed)) {
    return { from: start, to: start + source.length, scale: 1, embed, object: true, runs: [{ from: start, to: start + source.length, text: source, style: {} }] };
  }
  const runs: TextRun[] = [];
  const end = start + source.length;
  const push = (from: number, to: number, style: TextStyle, mark?: boolean, link?: TextLink) => {
    if (from < to) runs.push({ from, to, text: source.slice(from - start, to - start), style, ...(mark ? { mark } : {}), ...(link ? { link } : {}) });
  };
  const heading = /^ {0,3}(#{1,6})[ \t]+/.exec(source);
  const list = heading ? null : /^(\s*)[-*+] (?:\[(.)\] )?/.exec(source);
  const base: TextStyle = heading ? { bold: true } : {};
  let at = start;
  if (heading) { at += heading[0].length; push(start, at, base, true); }
  else if (list) {
    const indent = start + list[1].length;
    const status = list[2] === undefined ? undefined : taskStatus(list[2]);
    // An unknown status is just text after the bullet.
    at += list[0].length - (list[2] !== undefined && !status ? 4 : 0);
    push(start, indent, base);
    runs.push({ from: indent, to: at, text: !status ? '• ' : status === ' ' ? '☐  ' : '☑  ', style: base,
      ...(status ? { task: { status, at: at - 4 } } : {}) });
  }
  const text = (from: number, to: number) => source.slice(from - start, to - start);
  const nameOf = (node: Element) => inline.nodeSet.types[node.type].name;
  const childrenOf = (node: Element) => (node as unknown as { children?: readonly Element[] }).children ?? [];
  const walk = (nodes: readonly Element[], from: number, to: number, style: TextStyle, link?: TextLink) => {
    for (const node of nodes) {
      const name = nameOf(node), children = childrenOf(node);
      const plain = () => { push(from, node.from, style, false, link); from = node.to; };
      if (styles[name]) {
        plain();
        walk(children, node.from, node.to, { ...style, ...styles[name] }, link);
      } else if (name === 'ObsidianHighlight') {
        plain();
        const opened = children[0].to;
        const { color, length } = highlightColor(text(opened, node.to - 2));
        const marked = { ...style, highlight: color ?? true };
        push(node.from, opened + length, marked, true);
        walk(children.slice(1), opened + length, node.to, marked, link);
      } else if (marks.has(name)) {
        plain();
        push(node.from, node.to, style, true);
      } else if (name === 'Escape') {
        plain();
        push(node.from, node.from + 1, style, true);
        push(node.from + 1, node.to, style, false, link);
      } else if (link) continue;
      else if (name === 'WikiLink') {
        const { id, heading, pipe, incomplete } = wikiTarget(text(node.from + 2, node.to - 2));
        if (incomplete) continue;
        plain();
        const label = node.from + 2 + (pipe < 0 ? 0 : pipe + 1);
        push(node.from, label, style, true);
        push(label, node.to - 2, style, false, { note: id, heading });
        push(node.to - 2, node.to, style, true);
      } else if (name === 'ObsidianTag') {
        plain();
        push(node.from, node.to, style, false, { tag: text(node.from + 1, node.to) });
      } else if (name === 'Link' || name === 'Autolink' || name === 'URL') {
        const url = name === 'URL' ? node : children.find(child => nameOf(child) === 'URL');
        const brackets = children.filter(child => nameOf(child) === 'LinkMark');
        const label = name === 'Link' ? { from: brackets[0]?.to, to: brackets[1]?.from } : url;
        if (!url || !label || !(label.from < label.to)) continue; // Reference links stay as written.
        const target = linkTarget(text(url.from, url.to));
        const web = webLink(target), local = !web && name === 'Link' && relativeLink(target);
        if (!web && !(local && (local.id || local.heading))) continue;
        plain();
        push(node.from, label.from, style, true);
        walk(name === 'Link' ? children.filter(child => child.from >= label.from && child.to <= label.to) : [], label.from, label.to, style,
          web ? { web } : { note: (local as { id: string }).id, heading: (local as { heading?: string }).heading, relative: true });
        push(label.to, node.to, style, true);
      } // Everything else stays as written.
    }
    push(from, to, style, false, link);
  };
  walk(inline.parseInline(source.slice(at - start), at), at, end, base);
  return { from: start, to: end, scale: heading ? headingScale[heading[1].length - 1] : 1, runs };
}

const parsed = new WeakMap<{ text: string }, TextLine[]>();

const blockNames = new Set(['FencedCode', 'MathDisplay', 'Table', 'Blockquote', 'HorizontalRule', 'HTMLBlock']);
const richInline = new Set(['MathInline', 'InlineHtmlSpan']);

/** Whole-line ranges that only the note renderer can draw. */
function richBlocks(text: string) {
  const found: { from: number; to: number; object: boolean }[] = [];
  const add = (from: number, to: number, object = false) => {
    from = from && text.lastIndexOf('\n', from - 1) + 1; // A negative index would still search the first character.
    const end = text.indexOf('\n', to > from && text[to - 1] === '\n' ? to - 1 : to);
    const last = found.at(-1);
    if (last && from <= last.to) { last.to = Math.max(last.to, end < 0 ? text.length : end); last.object &&= object; }
    else found.push({ from, to: end < 0 ? text.length : end, object });
  };
  for (let block = inline.parse(text).topNode.firstChild; block; block = block.nextSibling) {
    const { name, from, to } = block;
    if (blockNames.has(name)) {
      add(from, to, name === 'MathDisplay' || name === 'FencedCode' && /^[`~]{3,}[ \t]*mermaid[ \t]*(?:\n|$)/i.test(text.slice(from, to)));
      continue;
    }
    // A list is drawn in one piece, since its lines mean nothing apart from each other.
    const list = /List$/.test(name);
    let whole = false;
    block.cursor().iterate(node => {
      // The board draws only plain bullets with ordinary tasks itself.
      const task = node.name === 'TaskMarker' && (!/[ xX]/.test(text[node.from + 1]) || node.node.parent?.parent?.parent?.name === 'OrderedList');
      if (!task && !richInline.has(node.name) && !blockNames.has(node.name)) return;
      if (list) whole = true; else add(node.from, node.to);
      return false;
    });
    if (whole) add(from, to);
  }
  return found;
}

export function readText(text: string): TextLine[] {
  const lines: TextLine[] = [];
  const blocks = richBlocks(text);
  for (let at = 0; at <= text.length;) {
    const block = blocks.find(block => block.from === at);
    const next = text.indexOf('\n', at);
    const to = block?.to ?? (next < 0 ? text.length : next);
    const source = text.slice(at, to);
    lines.push(block ? { from: at, to, scale: 1, embed: source, rich: true, object: block.object, runs: [{ from: at, to, text: source, style: {} }] } : readLine(source, at));
    at = to + 1;
  }
  return lines;
}

/** Rewrite where links and embeds point. `change` gets a decoded path without its heading, and returns a new one or nothing. */
export function changeLinks(text: string, change: (target: string, wiki: boolean) => string | undefined): string {
  const edits: { from: number; to: number; insert: string }[] = [];
  inline.parse(text).iterate({ enter(node) {
    const { name, from, to } = node;
    if (name === 'WikiLink' || name === 'WikiEmbed') {
      const start = from + (name === 'WikiEmbed' ? 3 : 2);
      const path = /^[^#|]*/.exec(text.slice(start, to - 2))![0].replace(/\\$/, '');
      const next = change(path.trim(), true);
      if (next !== undefined) edits.push({ from: start, to: start + path.length, insert: next });
    } else if (name === 'Link' || name === 'Image') {
      const url = node.node.getChild('URL');
      if (!url) return;
      const raw = text.slice(url.from, url.to), angled = raw.startsWith('<');
      const [path] = linkTarget(raw).split('#');
      const id = relativeLink(path)?.id;
      const next = id && change(id, false);
      if (!next) return;
      const encoded = next.split('/').map(part => encodeURIComponent(part).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
      const hash = raw.indexOf('#');
      edits.push({ from: url.from + (angled ? 1 : 0), to: hash < 0 ? url.to - (angled ? 1 : 0) : url.from + hash, insert: encoded });
    }
  } });
  for (const { from, to, insert } of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, from) + insert + text.slice(to);
  return text;
}

/** Items are replaced rather than changed, so each needs parsing once. */
export function textLines(item: { text: string }): TextLine[] {
  let lines = parsed.get(item);
  if (!lines) parsed.set(item, lines = readText(item.text));
  return lines;
}

/** Items that differ only in size or place share one parse. */
export function shareLines(from: { text: string }, to: { text: string }) {
  const lines = parsed.get(from);
  if (lines && from.text === to.text) parsed.set(to, lines);
}

/** The line of an item that holds an embed or a drawing and nothing else. */
export function loneEmbed(item: { text: string }): TextLine | undefined {
  const lines = textLines(item).filter(line => line.embed !== undefined || line.from < line.to && line.runs.some(run => run.text.trim()));
  return lines.length === 1 && lines[0].object ? lines[0] : undefined;
}

export const shownRuns = (line: TextLine) => line.runs.filter(run => !run.mark);

export type MeasureText = (text: string, size: number, style: TextStyle) => number;
/** The part of a run on one row, from `start` in the run's text. */
export type TextPiece = { run: TextRun; start: number; text: string };
/** One row on the board. A line has several if it wraps; an embed always has one. */
export type TextRow = { key: string; line: TextLine; indent: number; pieces: TextPiece[] };

const eastAsian = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}';
/** Text up to each place a row may end: after spaces and hyphens, and around Chinese and Japanese characters. */
const chunks = new RegExp(`[「『（【〈《]*[${eastAsian}][、。，．！？：；）」』】〉》…ー]*\\s*|[^\\s${eastAsian}]+?(?:-(?=\\p{L})|(?=[${eastAsian}])|\\s+|$)|\\s+`, 'gu');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function wrapLine(line: TextLine, size: number, limit: number, measure: MeasureText): Omit<TextRow, 'key'>[] {
  const runs = shownRuns(line), rows: Omit<TextRow, 'key'>[] = [];
  let row: Omit<TextRow, 'key'> = { line, indent: 0, pieces: [] }, used = 0, empty = true, hang = 0;
  const add = (run: TextRun, start: number, text: string, width: number) => {
    const last = row.pieces.at(-1);
    if (last?.run === run) last.text += text; else row.pieces.push({ run, start, text });
    used += width;
  };
  const next = () => {
    // Spaces at the end of a row take no room.
    for (let last = row.pieces.at(-1); last && !(last.text = last.text.trimEnd()); last = row.pieces.at(-1)) row.pieces.pop();
    rows.push(row);
    row = { line, indent: hang, pieces: [] };
    used = hang;
    empty = true;
  };
  // Wrapped list items line up after their bullet.
  const bullet = runs.findIndex((run, i) => i < 2 && (run.task || run.text === '• '));
  const first = bullet === 1 && runs[0].text.trim() ? 0 : bullet + 1;
  for (const run of runs.slice(0, first)) add(run, 0, run.text, measure(run.text, size, run.style));
  if (used <= limit / 2) hang = used;
  let index = first, column = 0;
  for (const [chunk] of runs.slice(first).map(run => run.text).join('').matchAll(chunks)) {
    const parts: { run: TextRun; start: number; text: string; width: number }[] = [];
    for (let left = chunk.length; left;) {
      const run = runs[index], text = run.text.slice(column, column + left);
      if (text) parts.push({ run, start: column, text, width: measure(text, size, run.style) });
      left -= text.length;
      column += text.length;
      if (column === run.text.length && left) { index++; column = 0; }
    }
    let ink = 0, room = chunk.trimEnd().length;
    for (const { run, text, width } of parts) {
      ink += text.length <= room ? width : room ? measure(text.slice(0, room), size, run.style) : 0;
      room = Math.max(0, room - text.length);
    }
    if (!empty && used + ink > limit) next();
    if (used + ink <= limit) for (const { run, start, text, width } of parts) add(run, start, text, width);
    else for (const { run, start, text } of parts) for (const { segment, index } of graphemes.segment(text)) {
      const width = measure(segment, size, run.style);
      if (!empty && segment.trim() && used + width > limit) next();
      add(run, start + index, segment, width);
      empty = false;
    }
    empty = false;
  }
  rows.push(row);
  return rows;
}

const wrapped = new WeakMap<object, { measure: MeasureText; rows: TextRow[] }>();
/** The rows an item is drawn in: on the board, in its bounds, under the pointer and in the saved picture alike. */
export function textRows(item: { text: string; size: number; width?: number }, measure: MeasureText): TextRow[] {
  const known = wrapped.get(item);
  if (known?.measure === measure) return known.rows;
  let embeds = 0;
  const rows = textLines(item).flatMap((line, i): TextRow[] => {
    if (line.embed !== undefined) return [{ key: `embed ${embeds++}`, line, indent: 0, pieces: [] }];
    if (!item.width) return [{ key: String(i), line, indent: 0, pieces: shownRuns(line).map(run => ({ run, start: 0, text: run.text })) }];
    return wrapLine(line, item.size * line.scale, item.width, measure).map((row, j) => ({ key: `${i} ${j}`, ...row }));
  });
  wrapped.set(item, { measure, rows });
  return rows;
}

export function styleClass({ bold, italic, strike, code, highlight }: TextStyle) {
  return [bold && 'bt-bold', italic && 'bt-italic', strike && 'bt-strike', code && 'bt-code', highlight && 'bt-highlight', typeof highlight === 'string' && `wb-highlight-${highlight}`].filter(Boolean).join(' ');
}
