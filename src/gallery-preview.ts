import { parser, Table } from '@lezer/markdown';
import { imageSpec, type LocalImage } from './image-preview';
import { isTagName, markdownExtras } from './markdown-extras';
import { wikiMarkdown } from './preview';
import { linkParts } from './preview-widgets';
import { propertyBlock } from './properties';
import { readTable, type TableAlignment } from './table-model';

export type GalleryInline = { kind: 'text' | 'math'; text: string };
type GalleryText = { text: string; inline?: GalleryInline[] };
export type GalleryLine = ({ kind: 'heading' | 'quote' | 'text' } & GalleryText)
  | { kind: 'image'; text: string; image: LocalImage }
  | { kind: 'math'; text: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'table'; text: string; rows: GalleryText[][]; alignments: TableAlignment[] };

const galleryParser = parser.configure([Table, wikiMarkdown, markdownExtras]);
const shorten = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const cleanInline = (line: string) => line
  .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/(\*\*|__|~~|`)(\S(?:.*?\S)?)\1/g, '$2');

function galleryText(source: string, limit: number): GalleryText {
  const text = shorten(cleanInline(source).trim(), limit);
  if (!source.includes('$') || source.length > limit) return { text };
  const inline: GalleryInline[] = [];
  let end = 0;
  galleryParser.parse(source).iterate({ enter(node) {
    if (node.name !== 'MathInline') return;
    if (node.from > end) inline.push({ kind: 'text', text: cleanInline(source.slice(end, node.from)) });
    inline.push({ kind: 'math', text: source.slice(node.from + 1, node.to - 1) });
    end = node.to;
    return false;
  } });
  if (!inline.length) return { text };
  if (end < source.length) inline.push({ kind: 'text', text: cleanInline(source.slice(end)) });
  return { text, inline };
}

function richRanges(body: string) {
  const ranges: { from: number; to: number; line?: GalleryLine }[] = [];
  const text = (from: number, to: number) => body.slice(from, to);
  let hasImage = false;
  galleryParser.parse(body).iterate({ enter(node) {
    const add = (line?: GalleryLine) => { ranges.push({ from: node.from, to: node.to, line }); return false; };
    const source = (name: string) => node.node.getChildren(name).map(part => text(part.from, part.to)).join('');
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
      const marks = node.node.getChildren('HeaderMark');
      const atx = node.name.startsWith('ATX');
      const from = atx ? marks[0].to : node.from;
      const to = atx && marks.length === 1 ? node.to : marks[marks.length - 1].from;
      const heading = galleryText(text(from, to).trim().replace(/\r?\n/g, ' '), 3600);
      return add(heading.text ? { kind: 'heading', ...heading } : undefined);
    }
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
      const language = source('CodeInfo').trim().split(/\s+/, 1)[0].toLowerCase();
      // Do not execute or display the source of active editor embeds.
      if (/^(query|mermaid|dataview(?:js)?)$/.test(language)) return add();
      const code = source('CodeText').split(/\r?\n/);
      if (!code.some(line => line.trim())) return add();
      const preview = code.slice(0, 4).map(line => shorten(line, 160)).join('\n');
      return add({ kind: 'code', text: `${preview}${code.length > 4 ? '\n…' : ''}`, language });
    }
    if (node.name === 'MathDisplay') {
      const [open, close] = node.node.getChildren('MathMark');
      const latex = close && text(open.to, close.from).trim();
      if (latex) return add({ kind: 'math', text: shorten(latex, 800) });
      return false;
    }
    if (node.name === 'Table') {
      const table = readTable(text(node.from, node.to));
      if (!table) return false;
      const rows = table.rows.slice(0, 4).map(row => row.slice(0, 4).map(cell => galleryText(cell.replace(/\\\|/g, '|'), 80)));
      return add({ kind: 'table', text: rows.map(row => row.map(cell => cell.text).join(' ')).join('\n'), rows,
        alignments: table.alignments.slice(0, 4) });
    }
    if (hasImage || (node.name !== 'Image' && node.name !== 'WikiEmbed')) return;
    const wiki = node.name === 'WikiEmbed';
    const parts = wiki ? undefined : linkParts(node.node, text);
    if (!wiki && !parts) return false;
    const raw = wiki ? text(node.from + 3, node.to - 2).replace(/\\\|/g, '|') : '';
    const pipe = raw.indexOf('|');
    const path = parts?.target ?? (pipe < 0 ? raw : raw.slice(0, pipe));
    const label = parts ? text(parts.labelFrom, parts.labelTo) : pipe < 0 ? '' : raw.slice(pipe + 1);
    const image = imageSpec(path, label, wiki);
    if (!image?.path || !image.mime) return false;
    hasImage = true;
    return add({ kind: 'image', image, text: image.label });
  } });
  return ranges;
}

function skipLeadingTags(body: string) {
  const lines = body.split('\n');
  const first = lines.findIndex(raw => {
    const line = raw.trim();
    return line && (/^(?: {4}| {0,3}\t)/.test(raw)
      || !line.split(/\s+/).every(word => word.startsWith('#') && isTagName(word.slice(1))));
  });
  return first === -1 ? '' : lines.slice(first).join('\n');
}

// Cards are bounded, inert excerpts; only local images can load attachments.
export function galleryExcerpt(markdown: string, fileStem?: string): GalleryLine[] {
  const start = propertyBlock(markdown)?.end ?? 0;
  let body = skipLeadingTags(markdown.slice(start, start + 3600));
  const firstBlock = galleryParser.parse(body).topNode.firstChild;
  for (let heading = firstBlock; heading; heading = heading.nextSibling) {
    const atx = heading.name === 'ATXHeading1';
    if (!atx && heading.name !== 'SetextHeading1') continue;
    const marks = heading.getChildren('HeaderMark');
    const from = atx ? marks[0].to : heading.from;
    const to = atx && marks.length === 1 ? heading.to : marks[marks.length - 1].from;
    const duplicate = body.slice(from, to).trim() === fileStem;
    const opening = heading.from === firstBlock?.from;
    if (duplicate || opening) {
      const head = body.slice(0, duplicate ? heading.from : heading.to);
      const tail = body.slice(heading.to + (body[heading.to] === '\r' ? 1 : 0));
      body = head + (opening ? `\n${skipLeadingTags(tail)}` : tail);
    }
    break;
  }
  const result: GalleryLine[] = [];
  function appendText(fragment: string) {
    const paragraph: string[] = [];
    function push(kind: 'heading' | 'quote' | 'text', source: string) {
      if (!source) return;
      const content = galleryText(source, 3600);
      if (content.text) result.push({ kind, ...content });
    }
    function flush() { push('text', paragraph.join(' ')); paragraph.length = 0; }
    for (const raw of fragment.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || /^(?:(?:[-*_]\s*){3,}|=+)$/.test(line)) { flush(); continue; }
      const kind = /^#{1,6}\s/.test(line) ? 'heading' : /^>\s?/.test(line) ? 'quote' : 'text';
      if (kind === 'text' && !/^(?:[-*+]|\d+[.)])\s/.test(line)) { paragraph.push(line); continue; }
      flush();
      push(kind, line.replace(/^#{1,6}\s+|^>\s?/g, '')
        .replace(/^(?:[-*+]\s+)\[([ xX])\]\s+/, (_, checked: string) => checked === ' ' ? '☐ ' : '☑ ')
        .replace(/^[-*+]\s+/, '• '));
    }
    flush();
  }
  let end = 0;
  for (const range of richRanges(body)) {
    appendText(body.slice(end, range.from));
    if (range.line) result.push(range.line);
    end = range.to;
  }
  appendText(body.slice(end));
  let count = Math.min(6, result.length);
  const hasMoreBody = result.slice(count).some(line => line.kind !== 'heading') || markdown.slice(start + 3600).trim().length > 0;
  if (hasMoreBody) while (result[count - 1]?.kind === 'heading') count--;
  return result.slice(0, count);
}
