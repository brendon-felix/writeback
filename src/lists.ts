import { ensureSyntaxTree, foldEffect, foldedRanges, syntaxTree, unfoldEffect } from '@codemirror/language';
import { insertNewlineContinueMarkupCommand } from '@codemirror/lang-markdown';
import { countColumn, EditorSelection, EditorState, Prec, Transaction } from '@codemirror/state';
import type { ChangeSpec, EditorState as State } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import type { Range } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { editingRanges } from './note-caret';

const isList = (node: SyntaxNode | null) => node?.name === 'BulletList' || node?.name === 'OrderedList';
const numberOf = (state: State, mark: SyntaxNode) => /^(\d+)[.)]$/.exec(state.sliceDoc(mark.from, mark.to))?.[1];

function listIndent(text: string) {
  // Markdown uses four-column tab stops. Measure within the quote container.
  const inner = text.replace(/^(?:[\t ]*>[\t ]?)+/, '');
  return countColumn(/^[\t ]*/.exec(inner)![0], 4);
}

function connected(state: State, left: SyntaxNode, right: SyntaxNode) {
  const first = state.doc.lineAt(left.from);
  const last = state.doc.lineAt(right.from);
  const indent = listIndent(first.text);
  if (listIndent(last.text) !== indent) return false;
  let gap = 0;
  for (let n = first.number + 1; n < last.number; n++) {
    const text = state.doc.line(n).text.replace(/^(?:[\t ]*>[\t ]?)+/, '');
    const whitespace = /^[\t ]*/.exec(text)![0];
    const column = countColumn(whitespace, 4);
    const marker = /^(?:[-+*]|\d{1,9}[.)])(?:[\t ]|$)/.test(text.slice(whitespace.length));
    if (marker && column < indent) return false;
    if (text.trim() && (column > indent || marker && column === indent)) gap = 0;
    else if (++gap > 1) return false;
  }
  return true;
}

const continueMarkup = insertNewlineContinueMarkupCommand({ nonTightLists: false });

let preparingContinuation = false;

function continueList(view: EditorView) {
  if (view.state.readOnly || view.composing) return false;
  let transaction: Transaction | undefined;
  // The stock continuation recognizes [x] but not themed markers. Give it
  // an equal-length temporary view of those tasks so it inserts [ ] without
  // rewriting the original status or disturbing its offsets/undo history.
  const state = view.state;
  const normalized: ChangeSpec[] = [];
  const tree = syntaxTree(state);
  for (const range of state.selection.ranges) {
    let node: SyntaxNode | null = tree.resolveInner(range.from, -1);
    while (node && node.name !== 'Task') node = node.parent;
    const marker = node?.getChild('TaskMarker');
    if (!marker || range.from < marker.to || state.doc.lineAt(range.to).number !== state.doc.lineAt(marker.from).number) continue;
    if (!/[ xX]/.test(state.sliceDoc(marker.from + 1, marker.from + 2))) {
      normalized.push({ from: marker.from + 1, to: marker.from + 2, insert: 'x' });
    }
  }
  const continuationState = normalized.length ? state.update({ changes: normalized, filter: false }).state : state;
  preparingContinuation = true;
  try { continueMarkup({ state: continuationState, dispatch: tr => { transaction = tr; } }); }
  finally { preparingContinuation = false; }
  if (!transaction) return false;
  // Let our own pass number siblings after insertion. The stock command's
  // numeric replacements stop at the first nonsequential sibling.
  const changes: ChangeSpec[] = [], reverseNumbers: ChangeSpec[] = [];
  transaction.changes.iterChanges((from, to, a, b, insert) => {
    const old = view.state.sliceDoc(from, to);
    if (/^\d+$/.test(old) && /^\d+$/.test(insert.toString())) {
      reverseNumbers.push({ from: a, to: b, insert: old });
    } else {
      changes.push({ from, to, insert });
    }
  });
  view.dispatch({ changes, selection: transaction.newSelection.map(transaction.state.changes(reverseNumbers)),
    scrollIntoView: true, userEvent: 'input.list' });
  return true;
}

export const listEditing = [
  Prec.high(keymap.of([{ key: 'Enter', run: continueList }])),
  EditorState.transactionFilter.of(tr => {
    // A ghost suggestion is an exact insertion, never a rewrite of existing list markers.
    if (preparingContinuation || !tr.docChanged || tr.isUserEvent('input.aiCompletion') || (!tr.isUserEvent('input') && !tr.isUserEvent('delete'))) return tr;
    const changed: { from: number; to: number; nextFrom: number; nextTo: number }[] = [];
    tr.changes.iterChanges((from, to, nextFrom, nextTo, inserted) => {
      const before = tr.startState.doc.lineAt(from);
      const after = tr.newDoc.lineAt(nextFrom);
      const prefix = /^[\t >]*(?:\d{1,9}[.)]|[-+*])(?:[\t ]+|$)/;
      if (inserted.lines > 1 || tr.startState.doc.lineAt(to).number !== before.number
          || [before, after].some((line, i) => {
            const marker = prefix.exec(line.text);
            return marker && (i ? nextFrom : from) - line.from < marker[0].length;
          })) {
        changed.push({ from, to, nextFrom, nextTo });
      }
    });
    if (!changed.length) return tr;
    const state = tr.state;
    const tree = ensureSyntaxTree(state, state.doc.length, 20);
    if (!tree) return tr;
    const orderedMark = (node: SyntaxNode) => node.name === 'ListMark' && node.parent?.parent?.name === 'OrderedList';
    const markAt = (pos: number) => {
      const mark = tree.resolve(pos, 1);
      return mark.from === pos && orderedMark(mark) ? mark : undefined;
    };
    const lists = new Map<number, SyntaxNode>();
    const touched = new Set<number>();
    const touch = (mark: SyntaxNode) => {
      touched.add(mark.from);
      const list = mark.parent!.parent!;
      lists.set(list.from, list);
    };
    const old = tr.startState;
    const oldTree = ensureSyntaxTree(old, changed.reduce((end, change) => Math.max(end, old.doc.lineAt(change.to).to), 0), 20);
    for (const { from, to, nextFrom, nextTo } of changed) {
      const first = state.doc.lineAt(nextFrom);
      const last = state.doc.lineAt(nextTo);
      // A whole-line insertion ends at the start of the untouched next line.
      const end = last.number !== first.number && nextTo === last.from ? last.from - 1 : last.to;
      // A whole-line deletion can leave the next list at the same offset
      // without changing its marker. Only check it via old connected siblings.
      const wholeLineDeletion = nextFrom === nextTo && to > from
        && from === old.doc.lineAt(from).from && to === old.doc.lineAt(to).from;
      if (!wholeLineDeletion) tree.iterate({ from: first.from, to: end, enter(node) {
        if (orderedMark(node.node)) touch(node.node);
      } });
      // When a marker moves to another depth or is removed, also update its
      // old run using a surviving sibling. Don't mark every ancestor as edited.
      oldTree?.iterate({ from: old.doc.lineAt(from).from, to: old.doc.lineAt(to).to, enter(node) {
        if (from > node.to || !orderedMark(node.node)) return;
        const item = node.node.parent!;
        const mapped = markAt(tr.changes.mapPos(node.from, 1));
        if (mapped && !(wholeLineDeletion && node.from < to)
          && listIndent(state.doc.lineAt(mapped.from).text) === listIndent(old.doc.lineAt(node.from).text)) return;
        for (const sibling of [item.prevSibling, item.nextSibling]) {
          const neighbor = sibling?.getChild('ListMark');
          if (!neighbor || (neighbor.from >= from && neighbor.from < to)) continue;
          const pair = neighbor.from < node.from ? [neighbor, node.node] : [node.node, neighbor];
          if (!connected(old, pair[0], pair[1])) continue;
          const surviving = markAt(tr.changes.mapPos(neighbor.from, 1));
          if (surviving) touch(surviving);
        }
      } });
    }
    const edits: { from: number; to: number; insert: string }[] = [];
    const padding = new Map<number, number>();
    for (const list of lists.values()) {
      const runs: SyntaxNode[][] = [];
      for (let item = list.firstChild; item; item = item.nextSibling) {
        const mark = item.getChild('ListMark');
        if (!mark) continue;
        const run = runs.at(-1);
        if (run && connected(state, run.at(-1)!, mark)) run.push(mark);
        else runs.push([mark]);
      }
      for (const run of runs) {
        if (!run.some(mark => touched.has(mark.from))) continue;
        let expected = Number(numberOf(state, run[0]));
        for (const mark of run) {
          const number = numberOf(state, mark);
          if (!number) continue;
          const item = mark.parent!;
          if (expected > 999_999_999) break;
          const value = String(expected++);
          if (Number(number) === Number(value)) continue;
          edits.push({ from: mark.from, to: mark.to - 1, insert: value });
          const delta = value.length - number.length;
          if (!delta) continue;
          // A wider marker raises CommonMark's continuation indent. Shift its
          // own continuation/children, never the indentation of sibling items.
          for (let n = state.doc.lineAt(mark.from).number + 1; n <= state.doc.lineAt(item.to).number; n++) {
            const line = state.doc.line(n);
            if (/^[\t ]+\S/.test(line.text)) padding.set(line.from, (padding.get(line.from) ?? 0) + delta);
          }
        }
      }
    }
    for (const [from, count] of padding) {
      const spaces = /^ */.exec(state.doc.lineAt(from).text)?.[0].length ?? 0;
      if (count > 0) edits.push({ from, to: from, insert: ' '.repeat(count) });
      else if (spaces) edits.push({ from, to: from + Math.min(spaces, -count), insert: '' });
    }
    return edits.length ? [tr, { changes: edits, sequential: true, annotations: Transaction.userEvent.of(tr.annotation(Transaction.userEvent) ?? 'input') }] : tr;
  }),
];

class Bullet extends WidgetType {
  toDOM(view: EditorView) {
    const span = view.dom.ownerDocument.createElement('span');
    span.className = 'wb-list-bullet';
    span.setAttribute('aria-hidden', 'true');
    return span;
  }
  ignoreEvent() { return false; }
}

const foldWidgets = new WeakMap<HTMLElement, FoldToggle>();
class FoldToggle extends WidgetType {
  constructor(readonly from: number, readonly to: number, readonly closed: boolean, readonly kind: 'heading' | 'list item', readonly bullet: boolean) { super(); }
  eq(other: FoldToggle) { return this.from === other.from && this.to === other.to && this.closed === other.closed && this.kind === other.kind && this.bullet === other.bullet; }
  updateDOM(button: HTMLElement) {
    const prior = foldWidgets.get(button);
    if (prior?.kind !== this.kind || prior.bullet !== this.bullet) return false;
    foldWidgets.set(button, this);
    button.setAttribute('aria-label', `${this.closed ? 'Expand' : 'Collapse'} ${this.kind}`);
    button.setAttribute('aria-expanded', String(!this.closed));
    return true;
  }
  toDOM(view: EditorView) {
    const button = view.dom.ownerDocument.createElement('button');
    button.className = this.kind === 'heading' ? 'wb-list-fold wb-heading-fold' : 'wb-list-fold';
    button.type = 'button';
    foldWidgets.set(button, this);
    this.updateDOM(button);
    const svgNS = 'http://www.w3.org/2000/svg';
    const chevron = view.dom.ownerDocument.createElementNS(svgNS, 'svg');
    chevron.classList.add('wb-list-chevron');
    chevron.setAttribute('viewBox', '0 0 12 12');
    chevron.setAttribute('aria-hidden', 'true');
    const path = view.dom.ownerDocument.createElementNS(svgNS, 'path');
    path.setAttribute('d', 'M2.5 4.25 6 7.75 9.5 4.25');
    chevron.append(path);
    button.append(chevron);
    if (this.bullet) {
      button.classList.add('wb-list-fold-bullet');
      button.append(new Bullet().toDOM(view));
    }
    button.addEventListener('mousedown', e => e.preventDefault());
    button.addEventListener('click', () => {
      const { from, to, closed } = foldWidgets.get(button)!;
      const selection = view.state.selection;
      const inside = (range: typeof selection.main) => range.to > from && range.from < to;
      view.dispatch({ effects: (closed ? unfoldEffect : foldEffect).of({ from, to }),
        selection: !closed && selection.ranges.some(inside)
          ? EditorSelection.create(selection.ranges.map(range => inside(range) ? EditorSelection.cursor(from) : range), selection.mainIndex)
          : undefined });
    });
    return button;
  }
}

export function foldToggle(state: State, range: { from: number; to: number }, at: number, kind: 'heading' | 'list item', bulletEnd?: number) {
  let closed = false;
  foldedRanges(state).between(range.from, range.from, (from, to) => { if (from === range.from && to === range.to) closed = true; });
  const widget = new FoldToggle(range.from, range.to, closed, kind, bulletEnd !== undefined);
  return bulletEnd === undefined ? Decoration.widget({ widget, side: -1 }).range(at)
    : Decoration.replace({ widget }).range(at, bulletEnd);
}

export function decorateList(state: State, item: SyntaxNode, decorations: Range<Decoration>[]) {
  const mark = item.getChild('ListMark');
  if (!mark) return;
  const line = state.doc.lineAt(mark.from);
  // CommonMark accepts a bare marker as an empty item. Live Preview waits
  // for the separator so typing the marker alone doesn't shift the line.
  if (!/^[\t ]/.test(line.text.slice(mark.to - line.from))) return;
  let depth = 0;
  for (let p = item.parent; p; p = p.parent) if (isList(p)) depth++;
  const prefix = state.sliceDoc(line.from, mark.from);
  const plainIndent = /^[\t ]*$/.test(prefix);
  const ranges = editingRanges(state);
  if (plainIndent) {
    const guides = Math.min(20, depth - 1);
    decorations.push(Decoration.line({ class: 'wb-list-line', attributes: { style: `--wb-list-depth:${guides}` } }).range(line.from));
    const caretInIndent = ranges.some(r => r.empty && r.head < mark.from && r.head >= line.from);
    if (prefix && !caretInIndent) decorations.push(Decoration.replace({}).range(line.from, mark.from));
  }
  const touched = ranges.some(r => r.from <= mark.to && r.to >= mark.from);
  const unordered = item.parent?.name === 'BulletList';
  const bullet = unordered && !touched;
  if (unordered && touched) {
    // Revealing the source marker should not move the marker column or its guide.
    decorations.push(Decoration.mark({ class: 'wb-list-source-marker' }).range(mark.from, mark.to));
  }
  if (item.to > line.to + 1 && state.doc.lineAt(item.to).number > line.number) {
    decorations.push(foldToggle(state, { from: line.to, to: item.to }, mark.from, 'list item', bullet ? mark.to : undefined));
  } else if (bullet) decorations.push(Decoration.replace({ widget: new Bullet() }).range(mark.from, mark.to));
}