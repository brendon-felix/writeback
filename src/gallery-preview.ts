import { parser } from '@lezer/markdown';
import { imageSpec, type LocalImage } from './image-preview';
import { isTagName, markdownExtras } from './markdown-extras';
import { wikiMarkdown } from './preview';
import { linkParts } from './preview-widgets';
import { propertyBlock } from './properties';

export type GalleryLine = { kind: 'heading' | 'quote' | 'text'; text: string }
  | { kind: 'image'; text: string; image: LocalImage };

const galleryParser = parser.configure([wikiMarkdown, markdownExtras]);

function firstLocalImage(body: string) {
  let found: { from: number; to: number; image: LocalImage } | undefined;
  const text = (from: number, to: number) => body.slice(from, to);
  galleryParser.parse(body).iterate({ enter(node) {
    if (found) return false;
    if (node.name !== 'Image' && node.name !== 'WikiEmbed') return;
    const wiki = node.name === 'WikiEmbed';
    const parts = wiki ? undefined : linkParts(node.node, text);
    if (!wiki && !parts) return false;
    const raw = wiki ? text(node.from + 3, node.to - 2).replace(/\\\|/g, '|') : '';
    const pipe = raw.indexOf('|');
    const path = parts?.target ?? (pipe < 0 ? raw : raw.slice(0, pipe));
    const label = parts ? text(parts.labelFrom, parts.labelTo) : pipe < 0 ? '' : raw.slice(pipe + 1);
    const image = imageSpec(path, label, wiki);
    if (image?.path && image.mime) found = { from: node.from, to: node.to, image };
    return false;
  } });
  return found;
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

// Cards are inert excerpts with at most one local image, never remote embeds.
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
  const snapshot = firstLocalImage(body);
  const lines: (string | GalleryLine)[] = snapshot ? [
    ...body.slice(0, snapshot.from).split(/\r?\n/),
    { kind: 'image', image: snapshot.image, text: snapshot.image.label },
    ...body.slice(snapshot.to).split(/\r?\n/),
  ] : body.split(/\r?\n/);
  let fence: string | undefined;
  for (const raw of lines) {
    if (typeof raw !== 'string') {
      result.push(raw);
      if (result.length === 6) break;
      continue;
    }
    const line = raw.trim();
    const delimiter = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    if (delimiter) { fence = delimiter[1]; continue; }
    if (!line || /^(?:(?:[-*_]\s*){3,}|=+)$/.test(line)) continue;
    const kind = /^#{1,6}\s/.test(line) ? 'heading' : /^>\s?/.test(line) ? 'quote' : 'text';
    const clean = line.replace(/^#{1,6}\s+|^>\s?/g, '')
      .replace(/^(?:[-*+]\s+)\[([ xX])\]\s+/, (_, checked: string) => checked === ' ' ? '☐ ' : '☑ ')
      .replace(/^[-*+]\s+/, '• ')
      .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)(\S(?:.*?\S)?)\1/g, '$2')
      .trim();
    if (!clean) continue;
    result.push({ kind, text: clean.length > 200 ? `${clean.slice(0, 199)}…` : clean });
    if (result.length === 6) break;
  }
  return result;
}
