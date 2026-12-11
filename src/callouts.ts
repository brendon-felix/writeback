import { MapMode, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Range } from '@codemirror/state';
import { Decoration, WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { SyntaxNode } from '@lezer/common';
import { calloutIcon, isCalloutKind, type CalloutKind } from './callout-icons';

const aliases: Record<string, CalloutKind> = {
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
  constructor(readonly at: number, readonly kind: CalloutKind, readonly text: string, readonly custom: boolean, readonly open: boolean | undefined) { super(); }
  eq(other: CalloutTitle) { return this.at === other.at && this.kind === other.kind && this.text === other.text && this.custom === other.custom && this.open === other.open; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const title = doc.createElement(this.open === undefined ? 'span' : 'button');
    title.className = 'wb-callout-title';
    if (this.open !== undefined) {
      (title as HTMLButtonElement).type = 'button';
      title.setAttribute('aria-expanded', String(this.open));
      title.setAttribute('aria-label', this.open ? 'Collapse callout' : 'Expand callout');
      title.setAttribute('aria-description', this.text);
      title.addEventListener('mousedown', event => { if (event instanceof MouseEvent && event.button === 0) event.preventDefault(); });
      title.addEventListener('click', () => {
        const restoreFocus = doc.activeElement === title;
        view.dispatch({ effects: setCallout.of({ at: this.at, open: !this.open }) });
        if (restoreFocus) view.dom.querySelector<HTMLElement>(`.wb-callout-title[data-callout-at="${this.at}"]`)?.focus();
      });
    }
    title.dataset.calloutAt = String(this.at);
    title.append(calloutIcon(doc, this.kind));
    if (!this.custom) title.append(this.text);
    if (this.open !== undefined) title.append(calloutIcon(doc, this.open ? 'open' : 'closed'));
    return title;
  }
}

export type CalloutLine = { kind: CalloutKind; depth: number; head: boolean; end: boolean };

export function decorateCallout(
  state: EditorState, node: SyntaxNode, decorations: Range<Decoration>[], lines: Map<number, CalloutLine>,
  touched: (from: number, to: number) => boolean,
) {
  const first = state.doc.lineAt(node.from);
  const header = /^>[\t ]*\[!([a-z\d_-]+)\]([+-])?([\t ]*)/i.exec(state.sliceDoc(node.from, first.to));
  if (!header) return;
  const type = header[1].toLowerCase();
  const kind: CalloutKind = isCalloutKind(type) ? type : Object.hasOwn(aliases, type) ? aliases[type] : 'note';
  const titleEnd = node.from + header[0].length;
  const last = state.doc.lineAt(node.to);
  const bodyFrom = first.number < last.number ? state.doc.line(first.number + 1).from : node.to;
  const foldable = !!header[2] && bodyFrom < node.to;
  const preferred = state.field(calloutState, false)?.get(node.from) ?? header[2] !== '-';
  const hidden = foldable && !preferred && !touched(bodyFrom, node.to);
  // Keep the whole nested prefix editable when the caret is on the title line.
  const editing = touched(first.from, first.to);
  const collapse = hidden && !editing;
  const depth = (lines.get(first.number)?.depth ?? -1) + 1;
  const end = collapse ? first.number : last.number;
  for (let n = first.number; n <= end; n++) lines.set(n, { kind, depth, head: n === first.number, end: n === end });
  if (!editing) {
    const custom = titleEnd < first.to;
    const label = custom ? state.sliceDoc(titleEnd, first.to) : type.replace(/(^|[-_])([a-z])/g, (_, boundary, letter: string) => `${boundary ? ' ' : ''}${letter.toUpperCase()}`);
    const title = new CalloutTitle(node.from, kind, label, custom, foldable ? !hidden : undefined);
    decorations.push(Decoration.replace({ widget: title }).range(node.from, titleEnd));
  }
  if (collapse) decorations.push(Decoration.replace({ block: true, inclusive: false }).range(bodyFrom, node.to));
  return { mark: !editing ? node.from : -1, prefixEnd: titleEnd, collapsed: collapse ? { from: bodyFrom, to: node.to } : undefined };
}
