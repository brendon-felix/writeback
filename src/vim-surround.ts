import { EditorSelection, Prec, type Extension, type Text } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { Vim, getCM, type OperatorArgs } from '@replit/codemirror-vim';

const surroundOperator = 'writebackSurround';
const surroundLine = 'writebackSurroundLine';
const bracketKeys: Partial<Record<string, string>> = {
  '(': '()', ')': '()', b: '()',
  '[': '[]', ']': '[]', r: '[]',
  '{': '{}', '}': '{}', B: '{}',
  '<': '<>', '>': '<>', a: '<>',
};

type Pair = { open: string; close: string };
type Span = { from: number; to: number };
type Pending =
  | { kind: 'add'; spans: Span[]; linewise: boolean; args: OperatorArgs[]; mainIndex?: number }
  | { kind: 'delete' | 'change'; count: number }
  | { kind: 'replace'; spans: (Span | undefined)[]; target: string };

// Like vim-surround, the opening bracket requests inner spaces; the closing
// bracket and aliases are tight. Other printable punctuation is symmetric.
function pairFor(key: string): Pair | undefined {
  const brackets = bracketKeys[key];
  if (brackets) {
    const pad = key === brackets[0] ? ' ' : '';
    return { open: brackets[0] + pad, close: pad + brackets[1] };
  }
  if (/^[!-/:-@\[-`{-~]$/.test(key)) return { open: key, close: key };
  return undefined;
}

function escaped(text: string, index: number) {
  let start = index;
  while (start > 0 && text[start - 1] === '\\') start--;
  return (index - start) % 2 !== 0;
}

function enclosing(doc: Text, pos: number, key: string, count: number): Span | undefined {
  const brackets = bracketKeys[key];
  if (brackets) {
    // When the cursor is on either delimiter it is still inside that pair.
    const text = doc.toString();
    const stack: number[] = [];
    for (let i = 0; i < text.length; i++) {
      if (text[i] === brackets[0] && !escaped(text, i)) stack.push(i);
      if (text[i] !== brackets[1] || !stack.length || escaped(text, i)) continue;
      const from = stack.pop()!;
      if (from <= pos && i >= pos && --count === 0) return { from, to: i + 1 };
      if (i > pos && stack.length === 0) break;
    }
  } else if (pairFor(key) && count === 1) {
    const line = doc.lineAt(pos);
    let from = -1, left = -1, right = -1;
    let empty: Span | undefined;
    const cursor = pos - line.from;
    const stacked = /^[*_`~=$%]$/.test(key);
    const onInnerClose = stacked && line.text[cursor] === key && line.text[cursor + 1] === key
      && /\S/.test(line.text[cursor - 1] ?? '') && line.text[cursor - 1] !== key;
    for (let i = 0; i < line.length; i++) {
      if (line.text[i] !== key || escaped(line.text, i)) continue;
      const at = line.from + i;
      if (at < pos || (at === pos && !onInnerClose)) left = at;
      else if (right < 0) right = at;
      if (from < 0) from = at;
      else {
        if (from <= pos && pos <= at) {
          const span = { from, to: at + 1 };
          if (!stacked || from + 1 < at) return span;
          empty = span;
        }
        from = -1;
      }
    }
    // Stacked Markdown delimiters look like empty pairs to the scan above.
    // Match their inner edges without crossing the gap between separate spans.
    if (stacked && left >= line.from && right > left + 1 &&
        /\S/.test(line.text[left - line.from + 1] ?? '') && /\S/.test(line.text[right - line.from - 1] ?? '')) {
      return { from: left, to: right + 1 };
    }
    return empty;
  }
  return undefined;
}

function addPair(view: EditorView, spans: Span[], linewise: boolean, pair: Pair, mainIndex?: number) {
  const { state } = view;
  const { doc } = state;
  const ends: { to: number; offset: number }[] = [];
  // Multiple motions can select the same word or overlapping lines.
  const merged: Span[] = [];
  const mergedIndices: number[] = [];
  const ordered = spans.map((span, index) => ({ span, index })).sort((a, b) => a.span.from - b.span.from);
  for (const { span, index } of ordered) {
    const last = merged.at(-1);
    if (last && (span.from < last.to || span.from === last.from)) last.to = Math.max(last.to, span.to);
    else merged.push({ ...span });
    mergedIndices[index] = merged.length - 1;
  }
  const edits = merged.flatMap(({ from, to }) => {
    let { open, close } = pair;
    if (linewise) {
      // A linewise range includes its trailing newline when there is one.
      if (to > from && doc.lineAt(to).from === to) to--;
      const indent = /^[ \t]*/.exec(doc.lineAt(from).text)![0];
      open = indent + open.trimEnd() + view.state.lineBreak;
      close = view.state.lineBreak + indent + close.trimStart();
    }
    ends.push({ to, offset: state.toText(from === to ? open + close : close).length - 1 });
    return from === to ? [{ from, insert: open + close }]
      : [{ from, insert: open }, { from: to, insert: close }];
  });
  const changes = state.changes(edits);
  // Normal mode sits on the closing delimiter, not the next character or EOL.
  const markers = ends.map(({ to, offset }) => EditorSelection.cursor(changes.mapPos(to, -1) + offset));
  const selection = mainIndex === undefined ? markers.at(-1)! : EditorSelection.create(markers, mergedIndices[mainIndex]);
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: 'input.vim.surround' });
  return view.state.selection.main.head;
}

function replacePairs(view: EditorView, spans: (Span | undefined)[], target: string, pair?: Pair) {
  const { state } = view;
  const { doc } = state;
  const seen = new Set<string>();
  const edits = spans.flatMap(span => {
    if (!span) return [];
    const { from, to } = span;
    const key = `${from}:${to}`;
    if (seen.has(key)) return [];
    seen.add(key);
    let innerFrom = from + 1;
    let innerTo = to - 1;
    if (target === bracketKeys[target]?.[0]) {
      // An opening bracket also requests trimming padding when removed.
      const inner = doc.sliceString(innerFrom, innerTo);
      innerFrom += inner.length - inner.trimStart().length;
      innerTo = Math.max(innerFrom, innerTo - (inner.length - inner.trimEnd().length));
    }
    return [{ from, to: innerFrom, insert: pair?.open ?? '' }, { from: innerTo, to, insert: pair?.close ?? '' }];
  }).sort((a, b) => a.from - b.from);
  if (!edits.length || edits.some((edit, i) => i > 0 && edit.from < edits[i - 1].to)) return;
  const changes = state.changes(edits);
  const selection = EditorSelection.create(state.selection.ranges.map((range, i) => {
    const span = spans[i];
    return span ? EditorSelection.cursor(pair ? changes.mapPos(span.to, -1) - 1 : changes.mapPos(span.from, -1)) : range.map(changes);
  }), state.selection.mainIndex);
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: 'input.vim.surround' });
}

const lineArgs = new WeakSet<OperatorArgs>();
const repeatPairs = new WeakMap<OperatorArgs, Pair>();

const surroundPlugin = ViewPlugin.fromClass(class {
  pending?: Pending;
  private keySelection?: EditorSelection;
  private nextRange = 0;

  startKey(selection: EditorSelection) {
    this.keySelection = selection.ranges.length > 1 ? selection : undefined;
    this.nextRange = 0;
  }

  collect(spans: Span[], linewise: boolean, args: OperatorArgs, virtual: boolean) {
    // Vim calls the operator once per independent selection, but passes all
    // rows of a Visual Block in one call. Keep the two cases distinct.
    const selection = this.keySelection;
    if (virtual && selection && !args.lastSel?.visualBlock) {
      const primary = this.nextRange++ === selection.mainIndex;
      const pending = this.pending?.kind === 'add' ? this.pending : { kind: 'add' as const, spans: [], linewise, args: [] };
      if (primary) pending.mainIndex = pending.spans.length;
      pending.spans.push(...spans);
      pending.args.push(args);
      this.pending = pending;
    } else this.pending = { kind: 'add', spans, linewise, args: [args] };
  }

  update(update: ViewUpdate) {
    if (update.docChanged || update.transactions.some(tr => tr.isUserEvent('select.pointer'))) this.pending = undefined;
  }
}, {
  eventHandlers: {
    blur() { this.pending = undefined; },
    keydown(event, view) {
      const cm = getCM(view);
      const state = cm?.state.vim;
      if (!cm || !state || state.insertMode || view.state.readOnly || view.composing || event.isComposing) return false;
      if (this.pending) {
        if (['Shift', 'Alt', 'Control', 'Meta'].includes(event.key)) return false;
        const pending = this.pending;
        this.pending = undefined;
        if (event.key === 'Escape' || (event.ctrlKey && event.key.toLowerCase() === 'c')) return true;
        if ((event.ctrlKey && !event.getModifierState('AltGraph')) || event.metaKey || event.key.length !== 1) return false;
        const pair = pairFor(event.key);
        if (!pair) return true;
        if (pending.kind === 'add') {
          for (const args of pending.args) repeatPairs.set(args, pair);
          addPair(view, pending.spans, pending.linewise, pair, pending.mainIndex);
        } else if (pending.kind === 'replace') {
          replacePairs(view, pending.spans, pending.target, pair);
        } else {
          const { doc, selection } = view.state;
          const spans = selection.ranges.map(range => enclosing(doc, range.head, event.key, pending.count));
          if (pending.kind === 'change') this.pending = { kind: 'replace', spans, target: event.key };
          else replacePairs(view, spans, event.key);
        }
        return true;
      }
      this.startKey(view.state.selection);
      if (state.visualMode || event.key !== 's' || event.ctrlKey || event.altKey || event.metaKey) return false;
      const input = state.inputState;
      const bufferedCount = input.keyBuffer.join('');
      if (!/^\d*$/.test(bufferedCount)) return false;
      if (input.operator === 'yank') {
        // Vim treats y as a complete operator, not a prefix of ys. Switch the
        // pending operator without disturbing normal y/yy or motion counts.
        input.operator = surroundOperator;
        input.operatorArgs = {};
        input.operatorShortcut = 'ys';
        return true;
      }
      if (input.operator === 'delete' || input.operator === 'change') {
        const kind = input.operator;
        if (bufferedCount) input.pushRepeatDigit(bufferedCount);
        const count = input.getRepeat() || 1;
        Vim.handleKey(cm, '<Esc>', 'surround');
        this.pending = { kind, count };
        return true;
      }
      return false;
    },
  },
});

let installed = false;
export function vimSurround(): Extension {
  if (!installed) {
    installed = true;
    Vim.defineOperator(surroundOperator, (cm, args, ranges, oldAnchor) => {
      const view: EditorView = cm.cm6;
      const plugin = view.plugin(surroundPlugin);
      if (!plugin || view.state.readOnly) return oldAnchor;
      const inlineLines = lineArgs.has(args);
      const spans = ranges.map(({ anchor, head }) => {
        let from = cm.indexFromPos(anchor);
        let to = cm.indexFromPos(head);
        if (from > to) [from, to] = [to, from];
        if (inlineLines) from += /^[ \t]*/.exec(view.state.sliceDoc(from, to))![0].length;
        if (!args.lastSel && !args.linewise) to = from + view.state.sliceDoc(from, to).trimEnd().length;
        return { from, to };
      }).sort((a, b) => a.from - b.from);
      const linewise = Boolean(args.linewise);
      const repeat = repeatPairs.get(args);
      if (repeat) return cm.posFromIndex(addPair(view, spans, linewise, repeat));
      plugin.collect(spans, linewise, args, cm.virtualSelectionMode());
      return oldAnchor;
    });
    Vim.defineMotion(surroundLine, (cm, head, { repeat }, _vim, input) => {
      if (input.operator !== surroundOperator || !input.operatorArgs) return;
      lineArgs.add(input.operatorArgs);
      const line = Math.min(head.line + repeat - 1, cm.lastLine());
      return [{ line: head.line, ch: 0 }, { line, ch: cm.getLine(line).length }];
    });
    Vim.mapCommand('ys', 'motion', surroundLine, {}, { context: 'operatorPending' });
    Vim.mapCommand('S', 'operator', surroundOperator, {}, { context: 'visual' });
  }
  return Prec.highest(surroundPlugin);
}
