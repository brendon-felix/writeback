import { isolateHistory } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, EditorState, Prec, StateEffect, StateField, Text } from '@codemirror/state';
import type { ChangeDesc, ChangeSpec, Transaction } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

const bracketClosers: Record<string, string> = { '[': ']', '(': ')', '{': '}', '<': '>' };
const symmetric = new Set(['`', "'", '"', '*', '_', '$', '%', '~', '=']);
const doubled = new Set(['~', '=']);
const keys = new Set([...Object.keys(bracketClosers), ...Object.values(bracketClosers), ...symmetric]);

type Delimiter = { at: number; text: string };
type Pair = { open: Delimiter; close: Delimiter; fence?: boolean };
const end = (delimiter: Delimiter) => delimiter.at + delimiter.text.length;

// Track generated closers, not matching punctuation the user wrote or pasted.
// Keep the opener linked to its closer so deletion also works across content.
function mapPair(pair: Pair, changes: ChangeDesc, doc?: Text): Pair | undefined {
  function map(token: Delimiter) {
    const at = changes.mapPos(token.at, 1);
    const to = changes.mapPos(end(token), -1);
    if (to - at === token.text.length && (!doc || doc.sliceString(at, to) === token.text)) return { ...token, at };
  }
  const open = map(pair.open), close = map(pair.close);
  return open && close ? { ...pair, open, close } : undefined;
}
const addPair = StateEffect.define<Pair>({ map: mapPair });

// Positions refer to the document after the completion's edit, like typed pairs.
export function trackAutoPair(open: Delimiter, close: Delimiter) {
  return addPair.of({ open, close });
}
const pairs = StateField.define<readonly Pair[]>({
  create: () => [],
  update(value, tr) {
    if (!tr.docChanged) return value;
    const added = tr.effects.flatMap(effect => effect.is(addPair) ? [effect.value] : []);
    const next = value.flatMap(pair => {
      const mapped = mapPair(pair, tr.changes, tr.newDoc);
      if (!mapped || added.some(({ open }) => open.at < end(mapped.open) && end(open) > mapped.open.at)) return [];
      return [mapped];
    });
    return [...next, ...added];
  },
});

function marked(state: EditorState, at: number) {
  return state.field(pairs).some(({ close }) => close.at <= at && at < end(close));
}

function fencePrefix(line: string) {
  // Continue quote containers and align a fence introduced by a list marker.
  const prefix = /^(?:[\t ]*>[\t ]?)*[\t ]*/.exec(line)![0];
  const list = /^(?:[-+*]|\d{1,9}[.)])[\t ]+/.exec(line.slice(prefix.length));
  return prefix + (list ? list[0].replace(/[^\t]/g, ' ') : '');
}

function pairingAllowed(view: EditorView) {
  const vim = getCM(view)?.state.vim;
  return !view.state.readOnly && !view.composing && (!vim || vim.insertMode);
}

/** Apply a single typed delimiter (never paste, a composition, or a programmatic edit). */
export function typeDelimiter(state: EditorState, key: string) {
  if (state.readOnly || !keys.has(key)) return null;
  const open = (bracketClosers[key] || symmetric.has(key)) ? key : '';
  const close = bracketClosers[key] ?? open;
  // Over a selection, one stroke already adds both characters. Ignore the second
  // for people used to typing `==`, rather than nesting another pair. An empty
  // update isn't typing, so an open color picker stays usable throughout.
  if (doubled.has(key) && state.selection.ranges.every(({ from, to, empty }) => !empty && marked(state, to)
    && state.sliceDoc(to, to + 2) === key + key && state.sliceDoc(Math.max(0, from - 3), from).replace(/^[^]*[^=~]/, '') === key + key)) return state.update({});
  let handled = false;
  const ranges = state.changeByRange(range => {
    const { from, to } = range;
    const line = state.doc.lineAt(from);
    const before = line.text.slice(0, from - line.from);
    const prev = before.slice(-1);
    const next = state.sliceDoc(to, to + 1);
    const fallback = () => ({ changes: { from, to, insert: key }, range: EditorSelection.cursor(from + 1) });
    function wrap(left: string, right: string, consumeLeft = 0, consumeRight = 0, block = false) {
      handled = true;
      const shift = left.length - consumeLeft;
      const insert = (value: string) => value.includes('\n') ? Text.of(value.split('\n')) : value;
      const changes: ChangeSpec = range.empty
        ? { from: from - consumeLeft, to: to + consumeRight, insert: insert(left + right) }
        : [{ from: from - consumeLeft, to: from, insert: insert(left) }, { from: to, to: to + consumeRight, insert: insert(right) }];
      const atom = doubled.has(key) ? 2 : left.length;
      const rightStart = to + shift;
      const opening = block ? { at: from - (consumeLeft || 2), text: '```' }
        : { at: from - consumeLeft - (atom - left.length), text: key.repeat(atom) };
      const closing = block ? { at: rightStart + right.length - 3, text: '```' } : { at: rightStart, text: right };
      const effects = addPair.of({ open: opening, close: closing, fence: block });
      return { changes, range: EditorSelection.range(range.anchor + shift, range.head + shift), effects };
    }

    if (!range.empty) {
      if (!open) return fallback();
      if (key === '`' && /(?:^|[^`])``$/.test(before) && state.sliceDoc(to, to + 2) === '``') {
        const prefix = fencePrefix(line.text);
        return wrap('```\n' + prefix, '\n' + prefix + '```', 2, 2, true);
      }
      const times = doubled.has(key) ? 2 : 1;
      return wrap(open.repeat(times), close.repeat(times));
    }

    // Math and comments have useful one- and two-character forms. A second
    // stroke in the empty generated pair grows it rather than stepping out.
    if ((key === '$' || key === '%') && prev === key && next === key && before.at(-2) !== key && !marked(state, from - 1) && marked(state, from)) {
      return wrap(key + key, key + key, 1, 1);
    }
    if (next === key && marked(state, from)) {
      handled = true;
      return { range: EditorSelection.cursor(from + 1) };
    }

    if (!open) return fallback();
    if (key === '`' && /(?:^|[^`])``$/.test(before)) {
      // Obsidian leaves the caret after the opener for a language name;
      // Enter is an ordinary newline and creates the first code line.
      return wrap('`', '\n' + fencePrefix(line.text) + '```', 0, 0, true);
    }
    if (doubled.has(key)) {
      if (prev === key && before.at(-2) !== key && !/\S/.test(before.at(-2) ?? '') && !/\S/.test(next)) {
        return wrap(key, key + key);
      }
    } else if (bracketClosers[key] ? !next || /[\s)\]}:;>"']/.test(next) : !/\S/.test(prev) && !/\S/.test(next)) {
      return wrap(open, close);
    }
    return fallback();
  });
  return handled ? state.update(ranges, { scrollIntoView: true, userEvent: 'input.type' }) : null;
}

function deleteLinkedClosers(tr: Transaction) {
  if (!tr.docChanged || !tr.isUserEvent('delete') || tr.startState.readOnly) return tr;
  const { startState: state } = tr;
  const removals: { from: number; to: number }[] = [];
  const seen = new Set<number>();
  function remove(from: number, to: number) {
    from = tr.changes.mapPos(from, 1);
    to = tr.changes.mapPos(to, -1);
    if (from < to) removals.push({ from, to });
  }
  function removePair(pair: Pair) {
    const { open, close, fence } = pair;
    if (seen.has(open.at)) return;
    seen.add(open.at);
    if (fence) {
      const line = state.doc.lineAt(open.at);
      if (/^[\t >]*$/.test(state.sliceDoc(line.from, open.at)) && !state.sliceDoc(end(open), line.to).trim()) {
        remove(line.from, line.to + 1);
      } else remove(open.at, end(open));
    } else if (open.text.length > 1) remove(open.at, end(open));
    const line = state.doc.lineAt(close.at);
    const prefix = state.sliceDoc(line.from, close.at);
    const suffix = state.sliceDoc(end(close), line.to);
    if (fence && line.from > 0 && /^[\t >]*$/.test(prefix) && !suffix.trim()) remove(line.from - 1, line.to);
    else remove(close.at, end(close));
  }
  tr.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
    if (from === to || inserted.length) return;
    for (const pair of state.field(pairs)) if (from < end(pair.open) && to > pair.open.at) removePair(pair);

    // A real Markdown fence can also be found after reopening the note, when
    // there is no typing history. Never match a different fence by scanning text.
    syntaxTree(state).iterate({ from, to, enter(ref) {
      if (ref.name !== 'FencedCode') return;
      const [opening, closing] = ref.node.getChildren('CodeMark');
      if (opening && closing && from < opening.to && to > opening.from) {
        const open = { at: opening.from, text: state.sliceDoc(opening.from, opening.to) };
        const close = { at: closing.from, text: state.sliceDoc(closing.from, closing.to) };
        if (open.text.startsWith('```')) removePair({ open, close, fence: true });
      }
      return false;
    } });
  });
  if (!removals.length) return tr;
  removals.sort((a, b) => a.from - b.from);
  const merged: typeof removals = [];
  for (const range of removals) {
    const last = merged.at(-1);
    if (last && last.to >= range.from) last.to = Math.max(last.to, range.to);
    else merged.push(range);
  }
  return [tr, { changes: merged, sequential: true, annotations: isolateHistory.of('full') }];
}

export const autoPair = [
  pairs,
  EditorState.transactionFilter.of(deleteLinkedClosers),
  // Run before the embedded HTML language's optional tag closer when typing
  // over our `>`; without a tracked angle pair it can still handle raw tags.
  Prec.high(EditorView.inputHandler.of((view, from, to, text) => {
    if (!pairingAllowed(view) || from !== view.state.selection.main.from || to !== view.state.selection.main.to) return false;
    const tr = typeDelimiter(view.state, text);
    if (!tr) return false;
    view.dispatch(tr);
    return true;
  })),
];
