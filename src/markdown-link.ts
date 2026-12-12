import { isolateHistory } from '@codemirror/commands';
import { EditorSelection, Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { hiddenFrontmatter } from './frontmatter';

export function insertMarkdownLink(view: EditorView) {
  const state = view.state;
  const body = state.facet(hiddenFrontmatter);
  if (state.readOnly || state.selection.ranges.some(range => range.from < body)) return;
  view.dispatch(state.changeByRange(range => {
    const label = state.doc.sliceString(range.from, range.to).replace(/\s*\n\s*/g, ' ').replace(/[\\\[\]]/g, '\\$&');
    const insert = label ? `[${label}](url)` : '[link text](url)';
    const from = range.from + (label ? label.length + 3 : 1);
    const to = from + (label ? 3 : 'link text'.length);
    return { changes: { from: range.from, to: range.to, insert }, range: EditorSelection.range(from, to) };
  }), { annotations: [Transaction.userEvent.of('input.link'), isolateHistory.of('full')], scrollIntoView: true });
  view.focus();
}
