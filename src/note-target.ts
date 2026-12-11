import type { Text } from '@codemirror/state';
import type { SyntaxNode, Tree } from '@lezer/common';

const headingPattern = /^(ATX|Setext)Heading([1-6])$/;
const normalized = (label: string) => label.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

function blockBounds(marker: SyntaxNode, doc: Text) {
  const paragraph = marker.parent;
  if (!paragraph || paragraph.name !== 'Paragraph') return;
  const item = paragraph.parent?.name === 'ListItem' ? paragraph.parent : null;
  if (item) return { from: item.from, to: item.to };
  if (paragraph.parent?.name !== 'Document') return;
  if (doc.sliceString(paragraph.from, marker.from).trim()) return { from: paragraph.from, to: marker.from };
  const previous = paragraph.prevSibling;
  if (previous && doc.sliceString(previous.to, paragraph.from).trim() === '') return { from: previous.from, to: previous.to };
}

export function noteTarget(doc: Text, tree: Tree, wanted: string, start = 0): { from: number; to: number; anchor: number } | undefined {
  if (wanted.startsWith('^')) {
    let target: ReturnType<typeof noteTarget>;
    tree.iterate({ enter(node) {
      if (target || (node.from < start && node.name !== 'Document')) return false;
      if (node.name === 'BlockId' && doc.sliceString(node.from, node.to) === wanted) {
        const block = blockBounds(node.node, doc);
        if (block) target = { ...block, anchor: block.to < node.from ? block.from : node.from };
      }
    } });
    return target;
  }
  const chain = wanted.split('#').map(normalized).filter(Boolean);
  if (!chain.length) return;
  const stack: { level: number; key: string }[] = [];
  let target: ReturnType<typeof noteTarget>;
  let level = 0;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.from < start) continue;
    const kind = headingPattern.exec(node.name);
    if (!kind) continue;
    const depth = Number(kind[2]);
    if (target && depth <= level) { target.to = node.from; break; }
    if (target) continue;
    const line = doc.lineAt(node.from);
    const key = normalized(doc.sliceString(node.from, line.to).replace(/^#{1,6}(?:[\t ]+|$)|[\t ]+#+[\t ]*$/g, ''));
    while (stack.at(-1) && stack.at(-1)!.level >= depth) stack.pop();
    stack.push({ level: depth, key });
    if (stack.length >= chain.length && stack.slice(-chain.length).every((heading, i) => heading.key === chain[i])) {
      target = { from: line.from, to: doc.length, anchor: line.from };
      level = depth;
    }
  }
  return target;
}
