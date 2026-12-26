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
  constructor(readonly kind: CalloutKind, readonly label: string) { super(); }
  eq(other: CalloutTitle) { return this.kind === other.kind && this.label === other.label; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const title = doc.createElement('span');
    title.className = 'wb-callout-title';
    title.append(calloutIcon(doc, this.kind), this.label);
    return title;
  }
}

class CalloutDisclosure extends WidgetType {
  constructor(readonly at: number, readonly label: string, readonly open: boolean) { super(); }
  eq(other: CalloutDisclosure) { return this.at === other.at && this.label === other.label && this.open === other.open; }
  updateDOM(button: HTMLElement) {
    const action = this.open ? 'Collapse callout' : 'Expand callout';
    button.dataset.calloutAt = String(this.at);
    button.setAttribute('aria-expanded', String(this.open));
    button.setAttribute('aria-label', action);
    button.setAttribute('aria-description', this.label);
    button.title = action;
    return true;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'wb-callout-disclosure';
    button.append(calloutIcon(doc, 'disclosure'));
    this.updateDOM(button);
    button.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
    button.addEventListener('click', () => {
      const at = Number(button.dataset.calloutAt);
      const restoreFocus = doc.activeElement === button;
      view.dispatch({ effects: setCallout.of({ at, open: button.getAttribute('aria-expanded') !== 'true' }) });
      if (restoreFocus && !button.isConnected) view.dom.querySelector<HTMLElement>(`.wb-callout-disclosure[data-callout-at="${at}"]`)?.focus();
    });
    return button;
  }
}

/** Read `> [!type]- ` at the start of a block quote; the title is whatever follows. */
export function calloutHeader(source: string) {
  const header = /^>[\t ]*\[!([a-z\d_-]+)\]([+-])?([\t ]*)/i.exec(source);
  if (!header) return;
  const type = header[1].toLowerCase();
  const kind: CalloutKind = isCalloutKind(type) ? type : Object.hasOwn(aliases, type) ? aliases[type] : 'note';
  const label = type.replace(/(^|[-_])([a-z])/g, (_, boundary, letter: string) => `${boundary ? ' ' : ''}${letter.toUpperCase()}`);
  return { kind, label, fold: header[2] as '+' | '-' | undefined, length: header[0].length };
}

const skins = new Map<string, string>();
/** Classes and colors for one slice of a callout, shared by Live Preview and Gallery. */
export function calloutAttributes({ kind, parents, head, end }: CalloutLine) {
  const key = `${kind}:${parents.join(',')}`;
  let style = skins.get(key);
  if (!style) {
    style = `--wb-callout-depth:${parents.length};--wb-callout-color:var(--wb-callout-${kind}-tone)`;
    if (parents.length) {
      const gutters = parents.flatMap((parent, i) => {
        const tint = `color-mix(in srgb, var(--wb-callout-${parent}-tone) var(--wb-callout-tint), transparent)`;
        const offset = `${i} * var(--wb-callout-step)`;
        return [`calc(${offset})`, `calc(100% - ${offset})`].map(x =>
          `linear-gradient(${tint}, ${tint}) ${x} 0 / var(--wb-callout-step) 100% no-repeat`);
      });
      style += `;--wb-callout-gutters:${gutters.join(',')}`;
    }
    skins.set(key, style);
  }
  return {
    class: `wb-callout wb-callout-${kind}${parents.length ? ' wb-callout-nested' : ''}${head ? ' wb-callout-head' : ''}${end ? ' wb-callout-end' : ''}`,
    'data-callout': kind,
    style,
  };
}

export type CalloutLine = { kind: CalloutKind; parents: readonly CalloutKind[]; head: boolean; end: boolean };

export function decorateCallout(
  state: EditorState, node: SyntaxNode, decorations: Range<Decoration>[], lines: Map<number, CalloutLine>,
  touched: (from: number, to: number) => boolean,
) {
  const first = state.doc.lineAt(node.from);
  const header = calloutHeader(state.sliceDoc(node.from, first.to));
  if (!header) return;
  const { kind } = header;
  const titleEnd = node.from + header.length;
  const last = state.doc.lineAt(node.to);
  const bodyFrom = first.number < last.number ? state.doc.line(first.number + 1).from : node.to;
  const foldable = !!header.fold && bodyFrom < node.to;
  const preferred = state.field(calloutState, false)?.get(node.from) ?? header.fold !== '-';
  const hidden = foldable && !preferred && !touched(bodyFrom, node.to);
  // Keep the whole nested prefix editable when the caret is on the title line.
  const editing = touched(first.from, first.to);
  const collapse = hidden && !editing;
  const parent = lines.get(first.number);
  const parents = parent ? [...parent.parents.slice(-5), parent.kind] : [];
  const end = collapse ? first.number : last.number;
  for (let n = first.number; n <= end; n++) lines.set(n, { kind, parents, head: n === first.number, end: n === end });
  if (!editing) {
    const custom = titleEnd < first.to;
    const label = custom ? state.sliceDoc(titleEnd, first.to) : header.label;
    decorations.push(Decoration.replace({ widget: new CalloutTitle(kind, custom ? '' : label) }).range(node.from, titleEnd));
    // Leave custom Markdown in the line so links and formatting retain their
    // own decorations. The disclosure belongs after the full rendered title.
    if (foldable) decorations.push(Decoration.widget({ widget: new CalloutDisclosure(node.from, label, !hidden), side: 1 }).range(first.to));
  }
  // Include the line break after the title. A block replacement for the
  // body leaves empty editor lines on both sides of the hidden range.
  if (collapse) decorations.push(Decoration.replace({ inclusive: false }).range(first.to, node.to));
  return { mark: !editing ? node.from : -1, prefixEnd: titleEnd, collapsed: collapse ? { from: bodyFrom, to: node.to } : undefined };
}
