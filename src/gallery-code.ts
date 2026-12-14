import { LanguageDescription } from '@codemirror/language';
import { highlightTree, tagHighlighter, tags } from '@lezer/highlight';
import { fenceLanguages } from './fence-languages';

const palette = tagHighlighter([
  { tag: [tags.keyword, tags.modifier, tags.operatorKeyword], class: 'gallery-token-keyword' },
  { tag: [tags.string, tags.regexp, tags.typeName], class: 'gallery-token-string' },
  { tag: [tags.number, tags.atom, tags.bool, tags.null], class: 'gallery-token-literal' },
  { tag: tags.comment, class: 'gallery-token-comment' },
]);

export function highlightGalleryCode(node: HTMLElement, { text, language }: { text: string; language: string }) {
  node.textContent = text;
  const syntax = LanguageDescription.matchLanguageName(fenceLanguages, language, false);
  if (!syntax) return;
  let mounted = true;
  void syntax.load().then(({ language }) => {
    if (!mounted) return;
    const doc = node.ownerDocument;
    const fragment = doc.createDocumentFragment();
    let last = 0;
    highlightTree(language.parser.parse(text), palette, (from, to, classes) => {
      fragment.append(text.slice(last, from));
      const token = doc.createElement('span');
      token.className = classes;
      token.textContent = text.slice(from, to);
      fragment.append(token);
      last = to;
    });
    fragment.append(text.slice(last));
    node.replaceChildren(fragment);
  }).catch(() => { /* Keep the plain code preview if a parser is unavailable. */ });
  return { destroy() { mounted = false; } };
}
