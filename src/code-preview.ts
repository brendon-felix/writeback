import { syntaxTree } from '@codemirror/language';
import { StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, EditorView, WidgetType } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { editingRanges } from './note-caret';

const setHover = StateEffect.define<number | null>();
export const codeHover = StateField.define<number | null>({
  create: () => null,
  update(value, tr) {
    if (tr.docChanged) value = null;
    for (const effect of tr.effects) if (effect.is(setHover)) value = effect.value;
    return value;
  },
});

function hover(view: EditorView, target: EventTarget | null) {
  const line = (target as Element | null)?.closest?.('.cm-line');
  const offset = line?.getAttribute('data-wb-code');
  const next = offset == null ? null : Number(offset);
  if (next !== view.state.field(codeHover)) view.dispatch({ effects: setHover.of(next) });
}

export const codeHoverEvents = EditorView.domEventHandlers({
  pointerover(event, view) { if (event.pointerType !== 'touch') hover(view, event.target); },
  pointerleave(_event, view) { hover(view, null); },
});

function marksOf(block: SyntaxNode) {
  const [open, close] = block.getChildren('CodeMark');
  return { open, close };
}

function codeText(state: EditorState, block: SyntaxNode) {
  // CodeText nodes omit Markdown container prefixes (e.g. quote markers
  // and list indentation). Join lines using the editor's actual separator.
  const { open, close } = marksOf(block);
  if (!open) return '';
  const first = state.doc.lineAt(open.to).number + 1;
  const last = close ? state.doc.lineAt(close.from).number - 1 : state.doc.lineAt(block.to).number;
  const pieces = block.getChildren('CodeText');
  const lines: string[] = [];
  let i = 0;
  for (let n = first; n <= last; n++) {
    const line = state.doc.line(n);
    while (i < pieces.length && pieces[i].to <= line.from) i++;
    const piece = pieces[i];
    lines.push(piece && piece.from < line.to ? state.sliceDoc(Math.max(line.from, piece.from), Math.min(line.to, piece.to)) : '');
  }
  return lines.join(state.lineBreak);
}

const copyIcons = {
  copy: 'M8 16H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2 M10 8h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z',
  copied: 'm5 12 4 4L19 6',
  failed: 'm6 6 12 12M18 6 6 18',
};
const resetTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
class CopyCode extends WidgetType {
  constructor(readonly from: number) { super(); }
  eq(other: CopyCode) { return this.from === other.from; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const wrap = doc.createElement('span');
    wrap.className = 'wb-code-copy';
    const button = doc.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', 'Copy code');
    const svgNS = 'http://www.w3.org/2000/svg';
    const icon = doc.createElementNS(svgNS, 'svg');
    for (const [name, value] of Object.entries({ viewBox: '0 0 24 24', width: '14', height: '14',
      fill: 'none', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round',
      'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false' })) icon.setAttribute(name, value);
    const shape = doc.createElementNS(svgNS, 'path');
    icon.append(shape);
    button.append(icon);
    const show = (state: keyof typeof copyIcons, title: string) => {
      shape.setAttribute('d', copyIcons[state]);
      button.title = title;
    };
    show('copy', 'Copy code');
    const status = doc.createElement('span');
    status.className = 'wb-code-copy-status';
    status.setAttribute('role', 'status');
    wrap.append(button, status);
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', async () => {
      let block: SyntaxNode | null = syntaxTree(view.state).resolve(this.from, 1);
      while (block && block.name !== 'FencedCode') block = block.parent;
      if (!block || block.from !== this.from) return;
      clearTimeout(resetTimers.get(wrap));
      try {
        await doc.defaultView!.navigator.clipboard.writeText(codeText(view.state, block));
        show('copied', 'Code copied');
        status.textContent = 'Code copied to clipboard';
      } catch {
        show('failed', 'Copy failed');
        status.textContent = 'Could not copy code to clipboard';
      }
      if (wrap.isConnected) resetTimers.set(wrap, setTimeout(() => {
        show('copy', 'Copy code');
        status.textContent = '';
      }, 1800));
    });
    return wrap;
  }
  destroy(dom: HTMLElement) { clearTimeout(resetTimers.get(dom)); }
}

export function decorateCode(state: EditorState, block: SyntaxNode, decorations: Range<Decoration>[]) {
  const { open, close } = marksOf(block);
  if (!open) return;
  const first = state.doc.lineAt(open.from);
  const last = state.doc.lineAt(block.to);
  const active = editingRanges(state).some(range => range.from <= block.to && range.to >= block.from);
  const hovered = state.field(codeHover, false) === block.from;
  for (let n = first.number; n <= last.number; n++) {
    const line = state.doc.line(n);
    decorations.push(Decoration.line({
      class: `wb-code-line${n === first.number ? ' wb-code-first' : ''}${n === last.number ? ' wb-code-last' : ''}${active || hovered ? ' wb-code-revealed' : ''}`,
      attributes: { 'data-wb-code': String(block.from) },
    }).range(line.from));
  }
  decorations.push(Decoration.mark({ class: 'wb-code-fence' }).range(open.from, first.to));
  if (close) decorations.push(Decoration.mark({ class: 'wb-code-fence' }).range(close.from, last.to));
  decorations.push(Decoration.widget({ widget: new CopyCode(block.from), side: 1 }).range(first.to));
}
