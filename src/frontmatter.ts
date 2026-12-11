import { EditorSelection, EditorState, Facet } from '@codemirror/state';
import type { Text } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';

export function frontmatterEnd(doc: Text): number {
  if (!/^\uFEFF?---[\t ]*$/.test(doc.line(1).text)) return 0;
  let mapping = false;
  for (let n = 2; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (/^(?:---|\.\.\.)[\t ]*$/.test(line.text)) {
      return mapping ? (n < doc.lines ? doc.line(n + 1).from : line.to) : 0;
    }
    if (!mapping && !/^[\t ]*(?:#.*)?$/.test(line.text)) {
      // Obsidian properties are a top-level YAML mapping. Don't mistake
      // introductory prose between two Markdown rules for frontmatter.
      if (!/^(?:[^\s:#][^:]*):(?:[\t ]|$)/.test(line.text)) return 0;
      mapping = true;
    }
  }
  return 0;
}

export const hiddenFrontmatter = Facet.define<number, number>({ combine: values => values[0] ?? 0 });
export const frontmatterPreview = [
  hiddenFrontmatter.compute(['doc'], state => frontmatterEnd(state.doc)),
  EditorView.atomicRanges.of(view => {
    const end = view.state.facet(hiddenFrontmatter);
    return end ? Decoration.set([frontmatterReplacement.range(0, end)]) : Decoration.none;
  }),
];

export const keepCaretOutsideFrontmatter = EditorState.transactionFilter.of(tr => {
  if (!tr.selection && !tr.docChanged && !tr.effects.length) return tr;
  const previous = tr.startState.facet(hiddenFrontmatter);
  if (previous && tr.docChanged && !tr.isUserEvent('undo') && !tr.isUserEvent('redo')) {
    // Backspace, an edit spanning the visible body, or a Vim operator must
    // not modify properties the user cannot see. Source has no such guard.
    let editsHidden = false;
    tr.changes.iterChangedRanges(from => { if (from < previous) editsHidden = true; });
    if (editsHidden) return [];
  }
  const end = tr.state.facet(hiddenFrontmatter);
  if (!end || !tr.newSelection.ranges.some(range => range.from < end)) return tr;
  const { ranges, mainIndex } = tr.newSelection;
  return [tr, { selection: EditorSelection.create(ranges.map(range => range.from < end
    ? EditorSelection.range(Math.max(range.anchor, end), Math.max(range.head, end)) : range), mainIndex), sequential: true }];
});

export const frontmatterReplacement = Decoration.replace({ block: true, inclusive: false });