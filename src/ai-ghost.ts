import { WidgetType, type EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { parser, Strikethrough } from '@lezer/markdown';
import { highlightColor, markdownExtras } from './markdown-extras';
import { wikiMarkdown } from './preview';
import { wikiTarget } from './preview-widgets';

const ghostMarkdown = parser.configure([Strikethrough, wikiMarkdown, markdownExtras]);
const formatting = {
  Emphasis: ['em', 'EmphasisMark'],
  StrongEmphasis: ['strong', 'EmphasisMark'],
  Strikethrough: ['s', 'StrikethroughMark'],
  ObsidianHighlight: ['mark', 'HighlightMark'],
} as const;

function appendText(output: HTMLElement, text: string) {
  if (text) output.appendChild(output.ownerDocument.createTextNode(text));
}

function inline(output: HTMLElement, node: SyntaxNode, text: string, from: number, to: number, depth = 0) {
  if (depth >= 32) {
    appendText(output, text.slice(from, to));
    return;
  }
  let pos = from;
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.from < from || child.to > to) continue;
    appendText(output, text.slice(pos, child.from));
    pos = child.to;
    const source = text.slice(child.from, child.to);
    // Never swallow a physical line break, even in a multiline link or code span.
    if (/[\r\n]/.test(source) || !styled(output, child, text, source, depth)) appendText(output, source);
  }
  appendText(output, text.slice(pos, to));
}

function styled(output: HTMLElement, node: SyntaxNode, text: string, source: string, depth: number) {
  const doc = output.ownerDocument;
  const name = node.name as keyof typeof formatting;
  if (Object.hasOwn(formatting, name)) {
    const [tag, marker] = formatting[name];
    const marks = node.getChildren(marker);
    if (marks.length < 2) return false;
    const wrapper = doc.createElement(tag);
    let from = marks[0].to;
    if (tag === 'mark') {
      wrapper.className = 'wb-highlight';
      const color = highlightColor(text.slice(from, marks.at(-1)!.from));
      if (color.color) wrapper.classList.add(`wb-highlight-${color.color}`);
      from += color.length;
    }
    inline(wrapper, node, text, from, marks.at(-1)!.from, depth + 1);
    output.append(wrapper);
    return true;
  }
  if (node.name === 'InlineCode') {
    const marks = node.getChildren('CodeMark');
    if (marks.length < 2) return false;
    const code = doc.createElement('code');
    code.className = 'wb-inline-code';
    const body = text.slice(marks[0].to, marks[1].from);
    code.textContent = /^ .* $/.test(body) && /[^ ]/.test(body) ? body.slice(1, -1) : body;
    output.append(code);
    return true;
  }
  if (node.name === 'Escape') {
    appendText(output, source.slice(1));
    return true;
  }
  if (node.name === 'WikiLink' || node.name === 'Link' || node.name === 'Autolink') {
    const label = doc.createElement('span');
    label.className = 'wb-ai-ghost-link';
    if (node.name === 'WikiLink') {
      const raw = source.slice(2, -2);
      const { incomplete, pipe } = wikiTarget(raw);
      if (incomplete) return false;
      label.textContent = raw.slice(pipe + 1);
    } else if (node.name === 'Autolink') {
      label.textContent = source.slice(1, -1);
    } else {
      const marks = node.getChildren('LinkMark');
      // References cannot be resolved from the suggestion alone.
      if (marks.length < 4 || text.slice(marks[2].from, marks[2].to) !== '(') return false;
      inline(label, node, text, marks[0].to, marks[1].from, depth + 1);
    }
    output.append(label);
    return true;
  }
  // Images, embeds, HTML, and unsupported syntax stay literal. Never invoke
  // the editor's preview renderers or set a destination/interactive attribute.
  return false;
}

function renderLive(output: HTMLElement, suggestion: string, startOfLine: boolean) {
  // A continuation is not the start of a Markdown block. Feed the parser a
  // synthetic prefix for its first line only, without including it in the DOM.
  const prefix = startOfLine ? '' : 'x ';
  const text = prefix + suggestion;
  let pos = prefix.length;
  const root = ghostMarkdown.parse(text).topNode;
  for (let block = root.firstChild; block; block = block.nextSibling) {
    appendText(output, text.slice(pos, block.from));
    const from = Math.max(block.from, prefix.length);
    if (block.name === 'Paragraph') {
      inline(output, block, text, from, block.to);
    } else if (/^ATXHeading[1-6]$/.test(block.name)) {
      const marks = block.getChildren('HeaderMark');
      const title = text.slice(marks[0].to, marks[1]?.from ?? block.to);
      if (title.trim()) {
        const heading = output.ownerDocument.createElement('strong');
        heading.className = 'wb-ai-ghost-heading';
        const start = marks[0].to + title.length - title.trimStart().length;
        inline(heading, block, text, start, start + title.trim().length);
        output.append(heading);
      } else appendText(output, text.slice(from, block.to));
    } else appendText(output, text.slice(from, block.to));
    pos = block.to;
  }
  appendText(output, text.slice(pos));
}

export class AiGhostWidget extends WidgetType {
  private readonly breaks: number;

  constructor(readonly text: string, readonly live: boolean, readonly startOfLine = false) {
    super();
    this.breaks = (text.match(/\r\n|[\r\n]/g) ?? []).length;
  }

  get lineBreaks() { return this.breaks; }

  eq(other: AiGhostWidget) {
    return this.text === other.text && this.live === other.live && this.startOfLine === other.startOfLine;
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const ghost = doc.createElement('span');
    ghost.className = 'wb-ai-ghost';
    ghost.setAttribute('aria-hidden', 'true');
    ghost.setAttribute('inert', '');
    ghost.setAttribute('contenteditable', 'false');
    if (this.live) renderLive(ghost, this.text, this.startOfLine);
    else ghost.textContent = this.text;
    if (/[\r\n]$/.test(this.text)) {
      // An empty inline box keeps the final blank line visible without adding
      // a character to textContent. Whitespace otherwise follows CodeMirror.
      const end = doc.createElement('span');
      end.style.display = 'inline-block';
      ghost.append(end);
    }
    return ghost;
  }
}
