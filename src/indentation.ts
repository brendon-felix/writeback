import { getIndentUnit, indentString, syntaxTree } from '@codemirror/language';
import { countColumn, EditorSelection, Prec } from '@codemirror/state';
import type { ChangeSpec, Line } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

const leadingSpace = (line: Line) => /^[\t ]*/.exec(line.text)![0];

function indentFromPrevious(view: EditorView) {
  const { state } = view;
  const vim = getCM(view)?.state.vim;
  if (state.readOnly || view.composing || (vim && !vim.insertMode)) return false;

  const groups: { first: number; last: number }[] = [];
  for (const range of state.selection.ranges) {
    const first = state.doc.lineAt(range.from).number;
    // A selection ending at column zero doesn't include that last line.
    const last = state.doc.lineAt(range.empty ? range.to : range.to - 1).number;
    const group = groups.at(-1);
    if (group && first <= group.last) group.last = Math.max(last, group.last);
    else groups.push({ first, last });
  }

  const tree = syntaxTree(state);
  const markAt = (line: Line, space: string) => {
    const start = line.from + space.length;
    const node = tree.resolve(start, 1);
    return node.name === 'ListMark' && node.from === start ? node : null;
  };
  const column = (text: string) => countColumn(text, state.tabSize);
  const unit = getIndentUnit(state);
  const changes: ChangeSpec[] = [];
  for (const { first, last } of groups) {
    const above = first > 1 ? state.doc.line(first - 1) : null;
    const aboveSpace = above ? leadingSpace(above) : '';
    const parentMark = above && markAt(above, aboveSpace);
    let target = column(aboveSpace) + unit;
    if (above && parentMark) {
      const markerEnd = parentMark.to - above.from;
      const gap = /^[\t ]*/.exec(above.text.slice(markerEnd))![0];
      const endColumn = column(above.text.slice(0, markerEnd));
      const gapWidth = column(above.text.slice(0, markerEnd) + gap) - endColumn;
      // CommonMark aligns children with the parent's content, not a fixed
      // number of spaces after the parent marker (especially for 10., 11., …).
      target = endColumn + (gapWidth > 0 && gapWidth <= 4 ? gapWidth : 1);
    }
    const line = state.doc.line(first);
    const whitespace = leadingSpace(line);
    const shift = target - column(whitespace);
    if (shift <= 0) continue;
    for (let n = first; n <= last; n++) {
      const row = state.doc.line(n);
      if (n !== first && !row.text) continue;
      const space = leadingSpace(row);
      changes.push({ from: row.from, to: row.from + space.length, insert: indentString(state, column(space) + shift) });
    }
    const movedMark = parentMark && markAt(line, whitespace);
    const ordered = movedMark && /^\d{1,9}([.)])$/.exec(state.sliceDoc(movedMark.from, movedMark.to));
    if (movedMark && ordered && state.sliceDoc(movedMark.from, movedMark.to) !== `1${ordered[1]}`) {
      // A new child ordered list must start at 1 to interrupt the parent's paragraph.
      changes.push({ from: movedMark.from, to: movedMark.to - 1, insert: '1' });
    }
  }
  if (changes.length) {
    const edit = state.changes(changes);
    const selection = EditorSelection.create(state.selection.ranges.map(range => range.empty
      ? EditorSelection.cursor(edit.mapPos(range.head, 1)) : range.map(edit)), state.selection.mainIndex);
    view.dispatch({ changes: edit, selection, scrollIntoView: true, userEvent: 'input.indent' });
  }
  return true; // Already one level deeper: don't indent again or tab to a button.
}

export const tabIndentation = [
  Prec.highest(keymap.of([{ key: 'Tab', run: indentFromPrevious }])),
  EditorView.domEventObservers({
    keydown(event, view) {
      // Vim handles Escape before CodeMirror's usual Escape-then-Tab exit.
      if (event.key === 'Escape' && getCM(view)?.state.vim) view.setTabFocusMode(2000);
    },
  }),
];