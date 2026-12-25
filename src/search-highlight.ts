import type { SearchHighlight } from './native';

const escaped = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');

export function searchPatterns(highlights: readonly SearchHighlight[]): RegExp[] {
  return highlights.flatMap(({ kind, text, matchCase }) => {
    const flags = matchCase ? 'gmu' : 'gimu';
    const source = kind === 'regex' ? text : kind === 'text' ? escaped(text)
      : `#${escaped(text)}(?:/[\\p{L}\\p{M}\\p{N}\\p{S}_\\u200d-]+)*(?![\\p{L}\\p{M}\\p{N}\\p{S}_/\\u200d-])`;
    // Rust validates the query. Its regular expressions can differ from JavaScript's.
    try { return [new RegExp(source, flags)]; } catch { return []; }
  });
}

export function matchRanges(text: string, patterns: readonly RegExp[]) {
  return patterns.flatMap(pattern => [...text.matchAll(pattern)].filter(match => match[0])
    .map(match => ({ from: match.index, to: match.index + match[0].length })));
}

export function rangeParts(text: string, ranges: readonly (readonly [number, number])[] = []) {
  const parts: { text: string; match: boolean }[] = [];
  let last = 0;
  for (const [from, to] of ranges) {
    if (from < last || to <= from || to > text.length) continue;
    if (from > last) parts.push({ text: text.slice(last, from), match: false });
    parts.push({ text: text.slice(from, to), match: true });
    last = to;
  }
  if (last < text.length) parts.push({ text: text.slice(last), match: false });
  return parts;
}

const previewBlock = '.gallery-cell, .gallery-code, .plain-preview, .table-rows > span, .note-preview-content > span';

export function previewMatches(root: HTMLElement, patterns: readonly RegExp[]): Range[] {
  if (!patterns.length) return [];
  const blocks = new Map<Element, Text[]>();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const parent = node.parentElement;
    const block = parent?.closest('.note-preview') && !parent.closest('.katex, .column') ? parent.closest(previewBlock) : undefined;
    if (block) blocks.set(block, [...blocks.get(block) ?? [], node]);
  }
  return [...blocks.values()].flatMap(nodes => {
    // A match can cross inline formatting, but not separate blocks.
    const text = nodes.map(node => node.data).join('');
    return matchRanges(text, patterns).map(({ from, to }) => {
      const range = root.ownerDocument.createRange();
      let at = 0;
      let started = false;
      for (const node of nodes) {
        const end = at + node.length;
        if (!started && from < end) { range.setStart(node, from - at); started = true; }
        if (to <= end) { range.setEnd(node, to - at); break; }
        at = end;
      }
      return range;
    });
  });
}

const highlightName = 'search-match';

// Paint rendered Markdown and code without editing DOM owned by Svelte.
// Titles and matching lines use <mark>, so WebViews without this API still show matches.
export function highlightPreviews(root: HTMLElement, initial: readonly RegExp[] | undefined) {
  if (!initial || typeof Highlight === 'undefined' || !CSS.highlights) return;
  let patterns = initial;
  let frame = 0;
  const highlight = new Highlight();
  CSS.highlights.set(highlightName, highlight);
  const paint = () => {
    frame = 0;
    highlight.clear();
    for (const range of previewMatches(root, patterns)) highlight.add(range);
  };
  const schedule = () => { if (!frame) frame = requestAnimationFrame(paint); };
  const observer = new MutationObserver(schedule);
  observer.observe(root, { childList: true, subtree: true, characterData: true });
  schedule();
  return {
    update(next: readonly RegExp[] | undefined) { patterns = next ?? []; schedule(); },
    destroy() {
      cancelAnimationFrame(frame);
      observer.disconnect();
      if (CSS.highlights.get(highlightName) === highlight) CSS.highlights.delete(highlightName);
    },
  };
}
