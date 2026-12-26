import type { SyntaxNode } from '@lezer/common';
import type { CalloutKind } from './callout-icons';
import { calloutHeader } from './callouts';
import { Autolink, parser, Strikethrough, Table } from '@lezer/markdown';
import { renderSafeHtml, webLink } from './html-preview';
import { imageSpec, type LocalImage } from './image-preview';
import { displayMathSource, highlightColor, isTagName, markdownExtras } from './markdown-extras';
import { wikiMarkdown } from './preview';
import { linkParts, referenceKey, relativeLink, wikiTarget } from './preview-widgets';
import { propertyBlock } from './properties';
import { readTable, type TableAlignment } from './table-model';
import { alternateTasks, taskStatus, type TaskStatus } from './tasks';

export type GalleryInline = { kind: 'text' | 'math' | 'code' | 'wiki-link'; text: string }
  | ({ kind: 'external-link' | 'markdown-link' | 'strong' | 'emphasis' | 'strike' } & GalleryText)
  | { kind: 'html'; text: string; html: string }
  | ({ kind: 'highlight'; color?: string } & GalleryText);
type GalleryText = { text: string; inline?: GalleryInline[] };
/** The callout a line belongs to. Lines stay flat, so each one draws its slice of the box. */
export type GalleryCallout = { id: number; kind: CalloutKind; parents: CalloutKind[]; head: boolean; end: boolean; fold?: 'open' | 'closed'; gapAfter?: true };
export type GalleryLine = ({ kind: 'heading' | 'quote' | 'text'; task?: TaskStatus } & GalleryText
  | { kind: 'image'; text: string; image: LocalImage }
  | { kind: 'math'; text: string }
  | { kind: 'html'; text: string; html: string }
  | { kind: 'code'; text: string; language: string }
  | { kind: 'table'; text: string; rows: GalleryText[][]; alignments: TableAlignment[] }) & { gapBefore?: true; list?: number; listIncomplete?: true; callout?: GalleryCallout };

const sourceLimit = 3600;
const blockLimit = 6;
// More rows than the tallest card can show, even for one-line list items.
const rowLimit = 48;

const galleryParser = parser.configure([Table, Strikethrough, Autolink, alternateTasks, wikiMarkdown, markdownExtras]);
const formatting = {
  StrongEmphasis: ['strong', 'EmphasisMark'], Emphasis: ['emphasis', 'EmphasisMark'],
  Strikethrough: ['strike', 'StrikethroughMark'], ObsidianHighlight: ['highlight', 'HighlightMark'],
} as const;
const shorten = (text: string, limit: number) => text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
const plainText = (parts: GalleryInline[]) => parts.map(part => part.kind === 'math' ? `$${part.text}$` : part.text).join('');
const hasStyledInline = (parts: GalleryInline[]) => parts.some(part => part.kind !== 'text');

const blockTag = /<\/?(?:address|article|aside|blockquote|br|caption|dd|details|div|dl|dt|fig\w+|footer|h[1-6r]|header|li|main|ol|p|pre|section|summary|t[dhr]|table|ul)\b/gi;
/** The readable text of an HTML snippet, or undefined if it would show nothing. */
function htmlText(html: string) {
  const content = renderSafeHtml(document, html.replace(blockTag, ' $&'));
  const text = (content.textContent ?? '').replace(/\s+/g, ' ').trim();
  return text || content.querySelector('hr') ? text : undefined;
}

function galleryText(source: string, limit: number, references: ReadonlyMap<string, string>): GalleryText {
  // Prefix as prose so inline snippets (for example table cells) aren't parsed as Markdown blocks.
  const input = `x ${source.trim()}`;
  const textAt = (from: number, to: number) => input.slice(from, to);
  const block = galleryParser.parse(input).topNode.firstChild!;

  function partsOf(node: SyntaxNode, from = node.from, to = node.to): GalleryInline[] {
    const parts: GalleryInline[] = [];
    function addText(text: string) {
      if (!text) return;
      const previous = parts.at(-1);
      if (previous?.kind === 'text') previous.text += text;
      else parts.push({ kind: 'text', text });
    }
    function addParts(children: GalleryInline[]) {
      for (const part of children) {
        if (part.kind === 'text') addText(part.text);
        else parts.push(part);
      }
    }
    let end = from;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.from < from || child.to > to) continue;
      addText(textAt(end, child.from));
      end = child.to;
      const raw = textAt(child.from, child.to);
      if (child.name === 'MathInline') {
        parts.push({ kind: 'math', text: raw.slice(1, -1) });
      } else if (child.name === 'InlineCode') {
        const marks = child.getChildren('CodeMark');
        let code = textAt(marks[0].to, marks[1].from);
        if (/^ .* $/.test(code) && /[^ ]/.test(code)) code = code.slice(1, -1);
        parts.push({ kind: 'code', text: code });
      } else if (child.name === 'WikiLink' || child.name === 'WikiEmbed') {
        const embed = child.name === 'WikiEmbed';
        const target = raw.slice(embed ? 3 : 2, -2);
        const { pipe, incomplete } = wikiTarget(target);
        const label = pipe < 0 ? target : target.slice(pipe + 1);
        if (incomplete) addText(raw);
        else if (embed) addText(label);
        else parts.push({ kind: 'wiki-link', text: label });
      } else if (child.name === 'Link' || child.name === 'Autolink' || child.name === 'URL' || child.name === 'Image') {
        // A bare URL or autolink is its own label; do not recurse into its URL child.
        const bare = child.name === 'URL' || child.name === 'Autolink';
        const link = child.name === 'URL' ? { target: raw, labelFrom: child.from, labelTo: child.to }
          : linkParts(child, textAt, references);
        if (!link) { addText(raw); continue; }
        const label = bare ? [] : partsOf(child, link.labelFrom, link.labelTo);
        const text = bare ? textAt(link.labelFrom, link.labelTo) : plainText(label);
        const kind = webLink(link.target) ? 'external-link'
          : child.name === 'Link' && relativeLink(link.target) ? 'markdown-link' : undefined;
        if (kind && text && child.name !== 'Image') {
          parts.push(hasStyledInline(label) ? { kind, text, inline: label } : { kind, text });
        } else if (bare) addText(text);
        else addParts(label);
      } else if (Object.hasOwn(formatting, child.name)) {
        const [kind, marker] = formatting[child.name as keyof typeof formatting];
        const marks = child.getChildren(marker);
        const start = marks[0].to, finish = marks.at(-1)!.from;
        const color = kind === 'highlight' ? highlightColor(textAt(start, finish)) : undefined;
        const inline = partsOf(child, start + (color?.length ?? 0), finish);
        const content = plainText(inline);
        parts.push({ kind, text: content, ...(color?.color ? { color: color.color } : {}),
          ...(hasStyledInline(inline) ? { inline } : {}) });
      } else if ((child.name === 'InlineHtmlSpan' || child.name === 'HTMLTag') && /^<br\s*\/?>$/i.test(raw)) {
        parts.push({ kind: 'html', text: ' ', html: '<br>' });
      } else if (child.name === 'InlineHtmlSpan') {
        const text = htmlText(raw);
        if (text) parts.push({ kind: 'html', text, html: raw });
      } else if (child.name === 'Escape') {
        addText(raw.slice(1));
      } else if (child.firstChild) {
        addParts(partsOf(child));
      } else {
        addText(raw);
      }
    }
    addText(textAt(end, to));
    return parts;
  }
  const inline = partsOf(block, 2, input.length);
  const text = plainText(inline);
  return text.length <= limit && hasStyledInline(inline) ? { text, inline } : { text: shorten(text, limit) };
}

type Callout = { from: number; to: number; headEnd: number; titleFrom: number; kind: CalloutKind; label: string; fold?: 'open' | 'closed' };

function readCallouts(body: string, tree: ReturnType<typeof galleryParser.parse>) {
  const callouts: Callout[] = [];
  tree.iterate({ enter({ name, from, to }) {
    if (name !== 'Blockquote') return;
    const newline = body.indexOf('\n', from);
    const headEnd = newline < 0 ? body.length : newline;
    const header = calloutHeader(body.slice(from, headEnd));
    if (!header) return;
    callouts.push({ from, to, headEnd, titleFrom: from + header.length, kind: header.kind, label: header.label,
      ...(header.fold && headEnd < to ? { fold: header.fold === '-' ? 'closed' : 'open' } : {}) });
  } });
  /** Callouts around a position, outermost first. */
  const around = (at: number) => callouts.filter(callout => callout.from <= at && at <= callout.to);
  const hidden = (at: number) => around(at).some(callout => callout.fold === 'closed' && at > callout.headEnd);
  return { callouts, around, hidden };
}

/** Drop the quote markers that prefix the later lines of a quoted block. */
function unquote(body: string, from: number, to: number) {
  const depth = body.slice(body.lastIndexOf('\n', from - 1) + 1, from).split('>').length - 1;
  const source = body.slice(from, to);
  return depth ? source.replace(new RegExp(`\\n(?:[\\t ]*>){1,${depth}}[\\t ]?`, 'g'), '\n') : source;
}

function richRanges(body: string, tree: ReturnType<typeof galleryParser.parse>, references: ReadonlyMap<string, string>, hidden: (at: number) => boolean) {
  const ranges: { from: number; to: number; line?: GalleryLine }[] = [];
  const text = (from: number, to: number) => body.slice(from, to);
  let hasImage = false;
  tree.iterate({ enter(node) {
    const add = (line?: GalleryLine) => { ranges.push({ from: node.from, to: node.to, line }); return false; };
    if (hidden(node.from)) return add();
    const source = (name: string) => node.node.getChildren(name).map(part => text(part.from, part.to)).join('');
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
      const marks = node.node.getChildren('HeaderMark');
      const atx = node.name.startsWith('ATX');
      const from = atx ? marks[0].to : node.from;
      const to = atx && marks.length === 1 ? node.to : marks[marks.length - 1].from;
      const heading = galleryText(text(from, to).replace(/\r?\n/g, ' '), 3600, references);
      return add(heading.text ? { kind: 'heading', ...heading } : undefined);
    }
    if (node.name === 'LinkReference') return add();
    if (node.name === 'FencedCode' || node.name === 'CodeBlock') {
      const language = source('CodeInfo').trim().split(/\s+/, 1)[0].toLowerCase();
      // Do not execute or display the source of active editor embeds.
      if (/^(query|mermaid|dataview(?:js)?)$/.test(language)) return add();
      const code = source('CodeText').replace(/\r(?=\n|$)/g, '').split('\n');
      if (!code.some(line => line.trim())) return add();
      const preview = code.slice(0, 4).map(line => shorten(line, 160)).join('\n');
      return add({ kind: 'code', text: `${preview}${code.length > 4 ? '\n…' : ''}`, language });
    }
    if (node.name === 'HTMLBlock') {
      // Blank lines can split one element over several blocks. Lone opening and
      // closing tags show nothing, so the Markdown between them stays readable.
      const html = unquote(body, node.from, node.to);
      const shown = htmlText(html);
      return add(shown === undefined ? undefined : { kind: 'html', text: shown, html });
    }
    if (node.name === 'MathDisplay') {
      const latex = displayMathSource(node.node, text);
      if (latex) return add({ kind: 'math', text: shorten(latex, 800) });
      return false;
    }
    if (node.name === 'Table') {
      const table = readTable(unquote(body, node.from, node.to));
      if (!table) return false;
      const rows = table.rows.slice(0, 4).map(row => row.slice(0, 4).map(cell => galleryText(cell.replace(/\\\|/g, '|'), 80, references)));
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

function skipLeadingTags(body: string, keepGap = false) {
  const lines = body.split('\n');
  let lastTag = -1;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    if (!line) continue;
    if (/^(?: {4}| {0,3}\t)/.test(raw)
      || !line.split(/\s+/).every(word => word.startsWith('#') && isTagName(word.slice(1)))) {
      return keepGap ? (lastTag < 0 ? body : `\n${lines.slice(lastTag + 1).join('\n')}`) : lines.slice(i).join('\n');
    }
    lastTag = i;
  }
  return '';
}

function withoutComments(body: string) {
  if (!body.includes('%%') && !body.includes('<!--')) return body;
  // Use Markdown's comment nodes so code and escaped markers remain literal.
  let visible = '', end = 0;
  galleryParser.parse(body).iterate({ enter(node) {
    if (!/^(?:Obsidian)?Comment(?:Block)?$/.test(node.name)) return;
    visible += body.slice(end, node.from);
    end = node.to;
    // Avoid doubling the space when a comment sits between words.
    if (!visible || /\s$/.test(visible)) {
      while (body[end] === ' ' || body[end] === '\t') end++;
    }
    return false;
  } });
  return visible + body.slice(end);
}

// Cards are bounded, inert excerpts; only local images can load attachments.
export function galleryExcerpt(markdown: string, fileStem?: string): GalleryLine[] {
  const start = propertyBlock(markdown)?.end ?? 0;
  let body = skipLeadingTags(withoutComments(markdown.slice(start, start + sourceLimit)));
  const sourceIncomplete = !!markdown.slice(start + sourceLimit).trim();
  let tree = galleryParser.parse(body);
  const firstBlock = tree.topNode.firstChild;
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
      const tail = body.slice(heading.to);
      body = head + (opening ? skipLeadingTags(tail, !duplicate) : tail);
      tree = galleryParser.parse(body);
    }
    break;
  }
  const references = new Map<string, string>();
  const tasks = new Map<number, TaskStatus>();
  const lists: { from: number; to: number }[] = [];
  const { callouts, around, hidden } = readCallouts(body, tree);
  const calloutStarts = new Set(callouts.map(callout => callout.from));
  tree.iterate({ enter(node) {
    // A callout, like a list, is kept together when fitting the card.
    if ((node.name === 'BulletList' || node.name === 'OrderedList' || node.name === 'Blockquote' && calloutStarts.has(node.from)) && node.from >= (lists.at(-1)?.to ?? 0)) {
      lists.push({ from: node.from, to: node.to });
    }
    if (node.name === 'TaskMarker') {
      const status = taskStatus(body[node.from + 1]);
      if (status !== undefined) tasks.set(node.from, status);
    }
    if (node.name !== 'LinkReference') return;
    const label = node.node.getChild('LinkLabel');
    const url = node.node.getChild('URL');
    if (label && url) {
      const key = referenceKey(body.slice(label.from, label.to));
      if (!references.has(key)) references.set(key, body.slice(url.from, url.to));
    }
    return false;
  } });

  const result: GalleryLine[] = [];
  const chains = new Map<GalleryLine, Callout[]>();
  let visibleEnd = 0, listIndex = 0;
  function append(line: GalleryLine, from: number, to: number, head?: Callout) {
    const chain = around(head?.from ?? from);
    const callout = chain.at(-1);
    const previous = result.at(-1);
    const continues = !!previous && !!callout && chains.get(previous)?.[0] === chain[0];
    if (callout) {
      line.callout = { id: callout.from, kind: callout.kind, parents: chain.slice(0, -1).slice(-6).map(parent => parent.kind),
        head: !!head, end: false, ...(head?.fold ? { fold: head.fold } : {}) };
      chains.set(line, chain);
    }
    if (previous && (continues ? /\n[\t \r>]*\n/ : /\n[\t \r]*\n/).test(body.slice(visibleEnd, from))) {
      // Space before a nested callout belongs to the box around it.
      if (continues && head && previous.callout) previous.callout.gapAfter = true;
      else line.gapBefore = true;
    }
    while (lists[listIndex] && from >= lists[listIndex].to) listIndex++;
    const list = lists[listIndex];
    if (list && to > list.from) line.list = list.from;
    result.push(line);
    visibleEnd = to;
  }
  function appendText(from: number, to: number) {
    const paragraph: string[] = [];
    let paragraphStart = from, paragraphEnd = from;
    function push(kind: 'heading' | 'quote' | 'text', source: string, start: number, end: number, task?: TaskStatus, head?: Callout) {
      const content = source ? galleryText(source, 3600, references) : { text: '' };
      if (content.text || task !== undefined) append({ kind, ...content, ...(task !== undefined ? { task } : {}) }, start, end, head);
    }
    function flush() {
      push('text', paragraph.join(' '), paragraphStart, paragraphEnd);
      paragraph.length = 0;
    }
    let offset = from;
    for (const raw of body.slice(from, to).split('\n')) {
      const line = raw.trim();
      const start = offset + raw.length - raw.trimStart().length;
      const end = offset + raw.trimEnd().length;
      offset += raw.length + 1;
      const head = callouts.find(callout => callout.from >= start && callout.from < end);
      if (head) {
        flush();
        if (!hidden(head.from)) push('text', body.slice(head.titleFrom, Math.max(head.titleFrom, end)).trim() || head.label, start, end, undefined, head);
        continue;
      }
      const quote = /^(?:>[ \t]*)+/.exec(line)?.[0] ?? '';
      const content = line.slice(quote.length);
      if (!content || /^(?:(?:[-*_]\s*){3,}|=+)$/.test(content) || hidden(start)) { flush(); continue; }
      const inCallout = around(start).length > 0;
      const kind = inCallout ? 'text' : quote ? 'quote' : /^#{1,6}\s/.test(line) ? 'heading' : 'text';
      const list = /^(?:[-*+]|\d+[.)])[ \t]+/.exec(content)?.[0];
      if (kind === 'text' && !list && !inCallout) {
        if (!paragraph.length) paragraphStart = start;
        paragraph.push(line);
        paragraphEnd = end;
        continue;
      }
      flush();
      if (list) {
        const taskStart = quote.length + list.length;
        const task = tasks.get(start + taskStart);
        if (task !== undefined) {
          push(kind, line.slice(taskStart + 3).trimStart(), start, end, task);
          continue;
        }
      }
      push(kind, kind === 'heading' ? content.replace(/^#{1,6}\s+/, '') : content.replace(/^[-*+]\s+/, '• '), start, end);
    }
    flush();
  }
  let end = 0;
  for (const range of richRanges(body, tree, references, hidden)) {
    appendText(end, range.from);
    if (range.line) append(range.line, range.from, range.to);
    end = range.to;
  }
  appendText(end, body.length);
  let count = 0;
  for (let block = 0; block < blockLimit && count < result.length && count < rowLimit; block++) {
    const list = result[count++].list;
    if (list !== undefined) while (count < rowLimit && result[count]?.list === list) count++;
  }
  const last = result[count - 1];
  const lastList = lists.at(-1);
  if (last?.list !== undefined && (result[count]?.list === last.list ||
      (sourceIncomplete && !hidden(body.length) && lastList?.from === last.list && !body.slice(lastList.to).trim()))) {
    last.listIncomplete = true;
  }
  if (sourceIncomplete || result.slice(count).some(line => line.kind !== 'heading')) {
    while (result[count - 1]?.kind === 'heading' && result[count - 1].list === undefined) count--;
  }
  const shown = result.slice(0, count);
  shown.forEach((line, i) => {
    const callout = chains.get(line)?.at(-1);
    const next = shown[i + 1] && chains.get(shown[i + 1]);
    if (line.callout && callout) line.callout.end = !next?.includes(callout);
  });
  return shown;
}
