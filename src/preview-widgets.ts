import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import katex from 'katex';
import 'katex/dist/katex.min.css';
import { decodeEntity, renderSafeHtml, setWebLink } from './html-preview';
import { disposeWebEmbeds } from './web-embed';
import { highlightColor } from './markdown-extras';
import { unresolvedWiki, type WikiContext } from './wiki-links';

export const previewLimit = 64_000;

export function mathElement(doc: Document, source: string, displayMode: boolean, tag = displayMode ? 'div' : 'span') {
  const element = doc.createElement(tag);
  element.className = displayMode ? 'wb-math wb-math-display' : 'wb-math';
  try {
    if (source.length > 12_000) throw new Error('This equation is too large to preview.');
    // KaTeX has no eqnarray. Its display-style array preserves the three
    // right/center/left columns without modifying the Markdown buffer.
    const compatible = displayMode ? source.replace(
      /^\\begin\s*\{eqnarray(\*?)\}([\s\S]*)\\end\s*\{eqnarray\1\}$/,
      (_match, _star, rows: string) => `\\begin{darray}{rcl}${rows}\\end{darray}`,
    ) : source;
    katex.render(compatible, element, { displayMode, trust: false, maxExpand: 500, maxSize: 24, strict: 'ignore' });
    if (compatible !== source) {
      const annotation = element.querySelector('annotation[encoding="application/x-tex"]');
      if (annotation) annotation.textContent = source;
    }
  } catch (error) {
    element.classList.add('wb-math-error');
    element.textContent = source;
    element.title = error instanceof Error ? error.message : 'Could not render this equation.';
  }
  return element;
}

export function wikiTarget(raw: string) {
  const pipe = raw.indexOf('|');
  const target = (pipe === -1 ? raw : raw.slice(0, pipe)).replace(/\\$/, '').trim();
  const [id, ...section] = target.split('#');
  const heading = section.join('#').trim() || undefined;
  const incomplete = (!id.trim() && !heading) || (section.length > 0 && !heading) || (pipe >= 0 && !raw.slice(pipe + 1).trim());
  return { id: id.trim(), heading, pipe, incomplete };
}

export function relativeLink(value: string) {
  if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(value)) return;
  try {
    const [path, ...heading] = value.split('#');
    const id = decodeURIComponent(path.trim());
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(id)) return;
    return { id, heading: decodeURIComponent(heading.join('#')) || undefined };
  } catch { return; }
}

function noteAttributes(element: HTMLElement, id: string, heading?: string, relative = false) {
  if (!id && !heading) return;
  element.classList.add('wb-wiki');
  element.setAttribute('role', 'link');
  element.tabIndex = 0;
  element.dataset.note = id;
  if (heading) element.dataset.heading = heading;
  if (relative) element.dataset.relative = '';
}

export const referenceKey = (label: string) => label.replace(/^\[|\]$/g, '').trim().replace(/\s+/g, ' ').toLowerCase();
const cleanDestination = (value: string) => value.replace(/^<|>$/g, '').replace(/\\([()])/g, '$1');

export function linkParts(node: SyntaxNode, text: Source, references?: ReadonlyMap<string, string>) {
  const url = node.getChild('URL');
  const marks = node.getChildren('LinkMark');
  if (!url) {
    if (!references || marks.length < 2) return;
    const linkLabel = node.getChild('LinkLabel');
    const labelFrom = marks[0].to;
    const labelTo = marks[1].from;
    const label = (linkLabel && referenceKey(text(linkLabel.from, linkLabel.to))) || referenceKey(text(labelFrom, labelTo));
    const target = references.get(label);
    if (target !== undefined) return { target: cleanDestination(target), labelFrom, labelTo };
    return;
  }
  const autolink = node.name === 'Autolink' || marks.length < 2;
  return { target: cleanDestination(text(url.from, url.to)), labelFrom: autolink ? url.from : marks[0].to, labelTo: autolink ? url.to : marks[1].from };
}

export class RenderedWidget extends WidgetType {
  constructor(
    readonly kind: string, readonly from: number, readonly source: string,
    readonly render: (doc: Document, view: EditorView) => Node,
    readonly block = false, readonly renderKey: readonly unknown[] = [],
    readonly callout?: { class: string; 'data-callout': string; style: string },
  ) { super(); }

  eq(other: RenderedWidget) {
    return this.kind === other.kind && this.from === other.from && this.source === other.source && this.block === other.block
      && this.callout?.class === other.callout?.class && this.callout?.style === other.callout?.style
      && this.renderKey.length === other.renderKey.length && this.renderKey.every((key, index) => key === other.renderKey[index]);
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const host = doc.createElement(this.block ? 'div' : 'span');
    host.className = `wb-rendered wb-rendered-${this.kind}`;
    host.append(this.render(doc, view));
    if (this.block && this.kind !== 'divider' && !view.state.readOnly) {
      const edit = doc.createElement('button');
      edit.type = 'button';
      edit.className = 'wb-rendered-edit';
      edit.textContent = 'Edit';
      edit.setAttribute('aria-label', `Edit ${this.kind} source`);
      edit.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
      edit.addEventListener('click', () => this.reveal(view));
      host.append(edit);
    } else if (!view.state.readOnly) {
      host.addEventListener('dblclick', event => {
        if (!(event.target as Element).closest('[data-note], [data-web-link]')) this.reveal(view);
      });
    }
    if (!this.callout) return host;
    // Block widgets are siblings of editor lines, not children of them.
    const surface = doc.createElement('div');
    for (const [name, value] of Object.entries(this.callout)) surface.setAttribute(name, value);
    surface.classList.add('wb-callout-block');
    surface.append(host);
    return surface;
  }

  destroy(dom: HTMLElement) {
    if (this.kind === 'html' || this.kind === 'page') disposeWebEmbeds(dom);
  }

  private reveal(view: EditorView) {
    view.dispatch({ selection: { anchor: this.from }, userEvent: 'select' });
    view.focus();
  }

  ignoreEvent(event: Event) {
    return !(event.target instanceof Element && event.target.closest('[data-note], [data-web-link]'));
  }
}

type Source = (from: number, to: number) => string;
const formatting: Record<string, [string, string]> = {
  Emphasis: ['em', 'EmphasisMark'], StrongEmphasis: ['strong', 'EmphasisMark'],
  Strikethrough: ['s', 'StrikethroughMark'], ObsidianHighlight: ['mark', 'HighlightMark'],
};

export function inMarkdownLink(node: SyntaxNode) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (parent.name === 'Link' || parent.name === 'Image') return true;
  }
  return false;
}

export function tagAttributes(name: string) {
  return { role: 'link', tabindex: '0', 'data-tag': name, title: 'Find notes with this tag' };
}

// Table cells use the already-parsed Markdown, not innerHTML or a second grammar.
function appendInline(doc: Document, output: Node, node: SyntaxNode, text: Source, references: ReadonlyMap<string, string>, context?: WikiContext, from = node.from, to = node.to) {
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < from || child.to > to) continue;
    if (child.from > pos) output.appendChild(doc.createTextNode(text(pos, child.from).replace(/\\\|/g, '|')));
    pos = child.to;
    const source = text(child.from, child.to);
    if (child.name === 'ObsidianComment' || child.name === 'Comment') continue;
    if (child.name === 'ObsidianTag' && !inMarkdownLink(child)) {
      const tag = doc.createElement('span');
      tag.className = 'wb-tag';
      tag.textContent = source;
      for (const [key, value] of Object.entries(tagAttributes(source.slice(1)))) tag.setAttribute(key, value);
      output.appendChild(tag);
      continue;
    }
    if (child.name === 'MathInline') { output.appendChild(mathElement(doc, source.slice(1, -1), false)); continue; }
    if (child.name === 'InlineHtmlSpan') { output.appendChild(renderSafeHtml(doc, source, { noteFormatting: true })); continue; }
    if (child.name === 'HTMLTag' && /^<br\s*\/?>$/i.test(source)) { output.appendChild(doc.createElement('br')); continue; }
    if (child.name === 'Escape' || child.name === 'Entity') {
      output.appendChild(doc.createTextNode(child.name === 'Escape' ? source.slice(1) : decodeEntity(doc, source)));
      continue;
    }
    if (child.name === 'InlineCode') {
      const code = doc.createElement('code');
      code.textContent = source.replace(/^`+|`+$/g, '').trim();
      output.appendChild(code);
      continue;
    }
    if (Object.hasOwn(formatting, child.name)) {
      const [tag, marker] = formatting[child.name];
      const delimiters = child.getChildren(marker);
      const wrapper = doc.createElement(tag);
      let start = delimiters[0]?.to ?? child.from;
      if (tag === 'mark') {
        const color = highlightColor(text(start, child.to));
        if (color.color) wrapper.className = `wb-highlight-${color.color}`;
        start += color.length;
      }
      appendInline(doc, wrapper, child, text, references, context, start, delimiters.at(-1)?.from ?? child.to);
      output.appendChild(wrapper);
      continue;
    }
    if (child.name === 'WikiLink' || child.name === 'IncompleteWikiLink') {
      const raw = source.slice(2, -2);
      const { id, heading, pipe, incomplete } = wikiTarget(raw);
      const link = doc.createElement('span');
      if (incomplete || child.name === 'IncompleteWikiLink') {
        link.className = 'wb-wiki-source wb-wiki-unresolved';
        link.textContent = source;
      } else {
        link.textContent = pipe < 0 ? raw : raw.slice(pipe + 1);
        noteAttributes(link, id, heading);
        if (unresolvedWiki(context, id)) {
          link.classList.add('wb-wiki-unresolved');
          link.title = 'Linked note not found';
        }
      }
      output.appendChild(link);
      continue;
    }
    if (child.name === 'Link' || child.name === 'Autolink' || child.name === 'URL') {
      const parts = child.name === 'URL' ? { target: source, labelFrom: child.from, labelTo: child.to } : linkParts(child, text, references);
      if (parts) {
        const link = doc.createElement('span');
        appendInline(doc, link, child, text, references, context, parts.labelFrom, parts.labelTo);
        if (!setWebLink(link, parts.target)) {
          const note = relativeLink(parts.target);
          if (note) noteAttributes(link, note.id, note.heading, true);
        }
        output.appendChild(link);
        continue;
      }
    }
    output.appendChild(doc.createTextNode(source.replace(/\\\|/g, '|')));
  }
  if (to > pos) output.appendChild(doc.createTextNode(text(pos, to).replace(/\\\|/g, '|')));
}

export function inlineFootnoteElement(doc: Document, node: SyntaxNode, text: Source, references: ReadonlyMap<string, string>, number: number, context?: WikiContext) {
  const span = doc.createElement('span');
  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'wb-inline-footnote-toggle';
  button.textContent = String(number);
  button.setAttribute('aria-label', `Inline footnote ${number}`);
  button.setAttribute('aria-expanded', 'false');
  const body = doc.createElement('span');
  body.className = 'wb-inline-footnote-body';
  body.hidden = true;
  appendInline(doc, body, node, text, references, context, node.from + 2, node.to - 1);
  button.onmousedown = event => { if (event.button === 0) event.preventDefault(); };
  button.onclick = () => {
    body.hidden = !body.hidden;
    button.setAttribute('aria-expanded', String(!body.hidden));
  };
  span.append(button, body);
  return span;
}

export function tableElement(doc: Document, node: SyntaxNode, text: Source, references: ReadonlyMap<string, string>, context?: WikiContext) {
  const table = doc.createElement('table');
  const header = node.getChild('TableHeader');
  const delimiter = node.getChild('TableDelimiter');
  if (!header || !delimiter) return table;
  const alignment = text(delimiter.from, delimiter.to).trim().replace(/^\||\|$/g, '').split('|')
    .map(cell => { const marker = cell.trim(); return marker.endsWith(':') ? marker.startsWith(':') ? 'center' : 'right' : 'left'; });
  const body = table.createTBody();
  const heading = table.createTHead();
  for (const row of [header, ...node.getChildren('TableRow')].slice(0, 400)) {
    const isHeader = row === header;
    // Lezer skips empty TableCell nodes, including empty headers. Use the
    // delimiter positions to place the rendered inline content in its column.
    const dividers = row.getChildren('TableDelimiter');
    if (dividers[0] && !text(row.from, dividers[0].from).trim()) dividers.shift();
    const cells = row.getChildren('TableCell');
    const tr = (isHeader ? heading : body).insertRow();
    let next = 0;
    for (let i = 0; i < alignment.length; i++) {
      const td = doc.createElement(isHeader ? 'th' : 'td');
      if (isHeader) td.setAttribute('scope', 'col');
      td.style.textAlign = alignment[i];
      const cell = cells[next];
      if (cell && cell.to <= (dividers[i]?.from ?? row.to)) {
        appendInline(doc, td, cell, text, references, context);
        next++;
      }
      tr.append(td);
    }
  }
  return table;
}