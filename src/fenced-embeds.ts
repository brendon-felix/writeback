import { Facet } from '@codemirror/state';
import type { NoteSearchResults } from './native';

export const embeddedQueries = '.wb-fenced-query';

export const runEmbeddedQuery = Facet.define<(query: string) => Promise<NoteSearchResults>, ((query: string) => Promise<NoteSearchResults>) | undefined>({ combine: values => values[0] });

export function queryTerms(source: string): string[][] {
  const tokens = source.match(/"(?:[^"\\]|\\["\\])*"|[^\s"]+|"/g) ?? [];
  if (tokens.length > 12) throw new Error('Use at most 12 search terms in an embed.');
  const groups: string[][] = [[]];
  for (const token of tokens) {
    if (token === 'OR') groups.push([]);
    else if (token.startsWith('"') && token.length > 1) groups.at(-1)!.push(token.slice(1, -1).replace(/\\(["\\])/g, '$1'));
    else if (/^tag:#?[\p{L}\p{M}\p{N}\p{S}_/\u200d-]+$/iu.test(token)) groups.at(-1)!.push(token);
    else if (/^[^"():/\[\]-][^"():\[\]]*$/.test(token)) groups.at(-1)!.push(token);
    else throw new Error('Embedded search supports words, quoted phrases, tag: filters, and OR.');
  }
  if (groups.some(group => !group.length || group.some(term => !term.trim()))) throw new Error('Enter a search term on each side of OR.');
  return groups;
}

export async function embeddedQuery(source: string, search: (term: string) => Promise<NoteSearchResults>): Promise<NoteSearchResults> {
  const groups = queryTerms(source);
  const terms = [...new Set(groups.flat())];
  const results = new Map(await Promise.all(terms.map(async term => [term, await search(term)] as const)));
  const seen = new Set<string>();
  const hits = [];
  for (const group of groups) {
    const [first, ...rest] = group.map(term => results.get(term)!);
    const required = rest.map(result => new Set(result.hits.map(hit => hit.id)));
    for (const hit of first.hits) if (!seen.has(hit.id) && required.every(ids => ids.has(hit.id))) {
      seen.add(hit.id);
      hits.push(hit);
    }
  }
  return { hits: hits.slice(0, 20), truncated: hits.length > 20 || [...results.values()].some(result => result.truncated) };
}

export function diagramNoteLinks(source: string) {
  const targets = new Set<string>();
  for (const [, nodes] of source.matchAll(/(?:^|[;\n])\s*class\s+([\w,-]+)\s+internal-link\s*(?=;|\n|$)/g)) {
    for (const target of nodes.split(',')) if (target && targets.size < 30) targets.add(target);
  }
  return [...targets];
}

export function fenceContent(doc: Document, kind: 'query' | 'mermaid', source: string, measure: () => void, run?: (query: string) => Promise<NoteSearchResults>, current?: string) {
  const host = doc.createElement('div');
  host.className = `wb-fenced-embed wb-fenced-${kind}`;
  const status = doc.createElement('p');
  status.setAttribute('role', 'status');
  status.textContent = kind === 'query' ? 'Searching workspace…' : 'Rendering diagram…';
  host.append(status);
  if (kind === 'query' && run) {
    let generation = 0;
    const refresh = () => {
      const token = ++generation;
      void run(source).then(result => {
        if (token !== generation || !host.isConnected) return;
        const hits = result.hits.filter(hit => hit.id !== current);
        host.querySelector('ul')?.remove();
        status.textContent = hits.length ? `${hits.length} matching ${hits.length === 1 ? 'note' : 'notes'}${result.truncated ? ' (limited results)' : ''}` : result.truncated ? 'No confirmed matches within the search limit.' : 'No matches.';
        const list = doc.createElement('ul');
        for (const hit of hits) {
          const row = doc.createElement('li'), link = doc.createElement('span');
          link.className = 'wb-wiki'; link.role = 'link'; link.tabIndex = 0;
          link.dataset.note = hit.id;
          link.textContent = hit.title;
          row.append(link, doc.createTextNode(` — ${hit.snippet}`)); list.append(row);
        }
        if (hits.length) host.append(list);
        measure();
      }).catch(error => { if (token === generation) status.textContent = String(error instanceof Error ? error.message : error); });
    };
    host.addEventListener('writeback-refresh-query', refresh);
    refresh();
  } else if (kind === 'mermaid') {
    void import('./mermaid-preview').then(async ({ renderMermaid }) => {
      if (!host.isConnected) return;
      await renderMermaid(host, source);
      if (!host.isConnected) return;
      const targets = diagramNoteLinks(source);
      measure();
      host.querySelector('img')?.addEventListener('load', measure, { once: true });
      if (!targets.length) return;
      const list = doc.createElement('div');
      list.className = 'wb-diagram-links';
      list.setAttribute('aria-label', 'Diagram note links');
      for (const target of targets) {
        const link = doc.createElement('span');
        link.className = 'wb-wiki'; link.role = 'link'; link.tabIndex = 0;
        link.dataset.note = target; link.textContent = target;
        list.append(link);
      }
      host.append(list);
    }).catch(() => { status.textContent = 'Could not render this Mermaid diagram.'; measure(); });
  }
  return host;
}
