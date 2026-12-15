import { highlightTree } from '@lezer/highlight';
import { codeColors } from './code-colors';
import { fenceLanguage } from './fence-languages';
import type { SourceFormat } from './source-formats';
import { loadSourceLanguage } from './source-language';

type Excerpt = { text: string } & ({ language: string } | { format: SourceFormat });

export function highlightGalleryCode(node: HTMLElement, initial: Excerpt) {
  let generation = 0;
  function update(excerpt: Excerpt) {
    const request = ++generation;
    const { text } = excerpt;
    node.textContent = text;
    const syntax = 'format' in excerpt ? loadSourceLanguage(excerpt.format)
      : fenceLanguage(excerpt.language)?.load();
    void syntax?.then(({ language }) => {
      if (request !== generation) return;
      const doc = node.ownerDocument;
      const fragment = doc.createDocumentFragment();
      let last = 0;
      highlightTree(language.parser.parse(text), codeColors, (from, to, classes) => {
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
  }
  update(initial);
  return { update, destroy() { generation++; } };
}
