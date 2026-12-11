import { foldService, syntaxTree } from '@codemirror/language';
import type { SyntaxNode } from '@lezer/common';
import { Prec } from '@codemirror/state';

const levelOf = (name: string) => Number(/^(?:ATX|Setext)Heading([1-6])$/.exec(name)?.[1] ?? 0);

export const headingFolding = Prec.high(foldService.of((state, start, end) => {
  const tree = syntaxTree(state);
  for (let node: SyntaxNode | null = tree.resolveInner(end, -1); node && node.from >= start; node = node.parent) {
    const level = levelOf(node.name);
    if (!level) continue;
    // The Markdown tree omits blank lines. End at the line break just
    // before the next peer/ancestor heading, leaving that heading visible.
    let to = node.parent?.name === 'Document' && tree.length === state.doc.length
      ? state.doc.length : node.to;
    for (let next = node.nextSibling; next; next = next.nextSibling) {
      const nextLevel = levelOf(next.name);
      if (nextLevel && nextLevel <= level) {
        to = state.doc.lineAt(next.from).from - 1;
        break;
      }
      to = Math.max(to, next.to);
    }
    return to > end ? { from: end, to } : null;
  }
  return null;
}));
