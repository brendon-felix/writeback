import { EditorSelection, EditorState, Facet } from '@codemirror/state';
import type { Text } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import { propertyBlock } from './properties';
import { propertyDisplay } from './property-preview';

export function frontmatterEnd(doc: Text): number {
  if (!/^\uFEFF?---[\t ]*$/.test(doc.line(1).text)) return 0;
  return propertyBlock(doc.sliceString(0, 64_001))?.end ?? 0;
}

// Replace complete lines, keeping the newline before the first body line.
// A replacement crossing that boundary can desync CodeMirror’s line heights.
export const frontmatterBlockEnd = (doc: Text, end: number) => doc.lineAt(end - 1).to;

export const hiddenFrontmatter = Facet.define<number, number>({ combine: values => values[0] ?? 0 });
export const frontmatterPreview = [
  hiddenFrontmatter.compute(['doc', propertyDisplay], state => state.facet(propertyDisplay) === 'source' ? 0 : frontmatterEnd(state.doc)),
  EditorView.atomicRanges.of(view => {
    const end = view.state.facet(hiddenFrontmatter);
    return end ? Decoration.set([frontmatterReplacement.range(0, frontmatterBlockEnd(view.state.doc, end))]) : Decoration.none;
  }),
];

export const keepCaretOutsideFrontmatter = EditorState.transactionFilter.of(tr => {
  if (!tr.selection && !tr.docChanged && !tr.effects.length) return tr;
  const previous = tr.startState.facet(hiddenFrontmatter);
  if (previous && tr.docChanged && !tr.isUserEvent('undo') && !tr.isUserEvent('redo') && !tr.isUserEvent('input.property')) {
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