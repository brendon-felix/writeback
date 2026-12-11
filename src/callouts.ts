import { MapMode, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';

const families: Record<string, [string, string]> = {
  note: ['blue', '✎'], abstract: ['blue', '≡'], info: ['blue', 'ℹ'], todo: ['blue', '☐'],
  tip: ['green', '✦'], success: ['green', '✓'], question: ['gold', '?'], warning: ['gold', '!'],
  failure: ['red', '×'], danger: ['red', '⚡'], bug: ['red', '!'], example: ['violet', '≡'], quote: ['neutral', '❝'],
};
const aliases: Record<string, string> = {
  summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success',
  help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure',
  missing: 'failure', error: 'danger', cite: 'quote',
};
const setCallout = StateEffect.define<{ at: number; open: boolean }>({
  map(value, changes) {
    const at = changes.mapPos(value.at, 1, MapMode.TrackDel);
    return at === null ? undefined : { at, open: value.open };
  },
});
export const calloutState = StateField.define<Map<number, boolean>>({
  create: () => new Map(),
  update(value, transaction) {
    if (!transaction.docChanged && !transaction.effects.some(effect => effect.is(setCallout))) return value;
    const next = new Map<number, boolean>();
    for (const [position, open] of value) {
      const mapped = transaction.changes.mapPos(position, 1, MapMode.TrackDel);
      if (mapped !== null) next.set(mapped, open);
    }
    for (const effect of transaction.effects) if (effect.is(setCallout)) next.set(effect.value.at, effect.value.open);
    return next;
  },
});

class CalloutTitle extends WidgetType {
  constructor(readonly at: number, readonly icon: string, readonly fallback: string, readonly open: boolean | undefined) { super(); }
  eq(other: CalloutTitle) { return this.at === other.at && this.icon === other.icon && this.fallback === other.fallback && this.open === other.open; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const title = doc.createElement(this.open === undefined ? 'span' : 'button');
    title.className = 'wb-callout-title';
    if (this.open !== undefined) {
      (title as HTMLButtonElement).type = 'button';
      title.setAttribute('aria-expanded', String(this.open));
      title.setAttribute('aria-label', this.open ? 'Collapse callout' : 'Expand callout');
      title.addEventListener('mousedown', event => { if (event instanceof MouseEvent && event.button === 0) event.preventDefault(); });
      title.addEventListener('click', () => view.dispatch({ effects: setCallout.of({ at: this.at, open: !this.open }) }));
    }
    const icon = doc.createElement('span');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = this.icon;
    title.append(icon);
    if (this.fallback) title.append(this.fallback);
    if (this.open !== undefined) {
      const arrow = doc.createElement('span');
      arrow.className = 'wb-callout-arrow';
      arrow.setAttribute('aria-hidden', 'true');
      arrow.textContent = this.open ? '⌄' : '›';
      title.append(arrow);
    }
    return title;
  }
}

export function decorateCallout(
  state: EditorState, node: SyntaxNode, decorations: Range<Decoration>[],
  touched: (from: number, to: number) => boolean,
) {
  const first = state.doc.lineAt(node.from);
  const header = /^>[\t ]*\[!([a-z\d_-]+)\]([+-])?([\t ]*)/i.exec(state.sliceDoc(node.from, first.to));
  if (!header) return;
  const type = header[1].toLowerCase();
  const [tone, icon] = families[aliases[type] ?? type] ?? families.note;
  const titleEnd = node.from + header[0].length;
  const last = state.doc.lineAt(node.to);
  const bodyFrom = first.number < last.number ? state.doc.line(first.number + 1).from : node.to;
  const foldable = !!header[2] && bodyFrom < node.to;
  const preferred = state.field(calloutState, false)?.get(node.from) ?? header[2] !== '-';
  const hidden = foldable && !preferred && !touched(bodyFrom, node.to);
  // When the title line is selected, keep source available and leave the body
  // open so deleting or changing the header never edits invisible text.
  const editing = touched(node.from, first.to);
  const collapse = hidden && !editing;
  for (let n = first.number; n <= (collapse ? first.number : last.number); n++) {
    decorations.push(Decoration.line({ class: `wb-callout wb-callout-${tone}${n === first.number ? ' wb-callout-head' : ''}${n === (collapse ? first.number : last.number) ? ' wb-callout-end' : ''}` }).range(state.doc.line(n).from));
  }
  if (!editing) {
    const title = new CalloutTitle(node.from, icon, titleEnd === first.to ? type[0].toUpperCase() + type.slice(1) : '', foldable ? !hidden : undefined);
    decorations.push(Decoration.replace({ widget: title }).range(node.from, titleEnd));
  }
  if (collapse) decorations.push(Decoration.replace({ block: true, inclusive: false }).range(bodyFrom, node.to));
  return { mark: !editing ? node.from : -1, prefixEnd: titleEnd, collapsed: collapse ? { from: bodyFrom, to: node.to } : undefined };
}