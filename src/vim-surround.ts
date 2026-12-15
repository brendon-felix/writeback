import { Prec, type Extension, type Text } from '@codemirror/state';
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
  | { kind: 'add'; spans: Span[]; linewise: boolean; args: OperatorArgs }
  | { kind: 'delete' | 'change'; count: number }
  | { kind: 'replace'; span?: Span; target: string };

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
    let from = -1;
    for (let i = 0; i < line.length; i++) {
      if (line.text[i] !== key || escaped(line.text, i)) continue;
      if (from < 0) from = line.from + i;
      else {
        const to = line.from + i + 1;
        if (from <= pos && pos < to) return { from, to };
        from = -1;
      }
    }
  }
  return undefined;
}

function addPair(view: EditorView, spans: Span[], linewise: boolean, pair: Pair) {
  const { doc } = view.state;
  const changes = spans.flatMap(({ from, to }) => {
    let { open, close } = pair;
    if (linewise) {
      // A linewise range includes its trailing newline when there is one.
      if (to > from && doc.lineAt(to).from === to) to--;
      const indent = /^[ \t]*/.exec(doc.lineAt(from).text)![0];
      open = indent + open.trimEnd() + view.state.lineBreak;
      close = view.state.lineBreak + indent + close.trimStart();
    }
    return from === to ? [{ from, insert: open + close }]
      : [{ from, insert: open }, { from: to, insert: close }];
  });
  view.dispatch({ changes, selection: { anchor: spans[0].from }, userEvent: 'input.vim.surround' });
}

function replacePair(view: EditorView, { from, to }: Span, target: string, pair?: Pair) {
  const { doc } = view.state;
  let innerFrom = from + 1;
  let innerTo = to - 1;
  if (target === bracketKeys[target]?.[0]) {
    // An opening bracket also requests trimming padding when removed.
    const inner = doc.sliceString(innerFrom, innerTo);
    innerFrom += inner.length - inner.trimStart().length;
    innerTo = Math.max(innerFrom, innerTo - (inner.length - inner.trimEnd().length));
  }
  view.dispatch({
    changes: [
      { from, to: innerFrom, insert: pair?.open ?? '' },
      { from: innerTo, to, insert: pair?.close ?? '' },
    ],
    selection: { anchor: from },
    userEvent: 'input.vim.surround',
  });
}

const lineArgs = new WeakSet<OperatorArgs>();
const repeatPairs = new WeakMap<OperatorArgs, Pair>();

const surroundPlugin = ViewPlugin.fromClass(class {
  pending?: Pending;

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
          repeatPairs.set(pending.args, pair);
          addPair(view, pending.spans, pending.linewise, pair);
        } else if (pending.kind === 'replace') {
          if (pending.span) replacePair(view, pending.span, pending.target, pair);
        } else {
          const span = enclosing(view.state.doc, view.state.selection.main.head, event.key, pending.count);
          if (pending.kind === 'change') this.pending = { kind: 'replace', span, target: event.key };
          else if (span) replacePair(view, span, event.key);
        }
        return true;
      }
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
      if (repeat) addPair(view, spans, linewise, repeat);
      else plugin.pending = { kind: 'add', spans, linewise, args };
      return repeat ? cm.posFromIndex(spans[0].from) : oldAnchor;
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
