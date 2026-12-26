import { Compartment, Facet } from '@codemirror/state';
import type { NoteSummary } from './native';
import { nearestPath, outerFolders } from './vault-tree';

const withoutExtension = (path: string) => path.replace(/\.(?:md|markdown)$/i, '');

export function wikiResolver(notes: NoteSummary[], isVault: boolean) {
  const ids = new Set(notes.map(note => note.id));
  const paths = new Map<string, string>();
  const sourcePaths = new Map<string, string>();
  const stems = new Map<string, string | null>();
  const names = new Map<string, string[]>();
  function add(index: Map<string, string | null>, key: string, id: string) {
    const existing = index.get(key);
    index.set(key, existing === undefined || existing === id ? id : null);
  }
  if (isVault) for (const { id, path, group } of notes) {
    if (!path || group !== 'Workspace') continue;
    paths.set(path, id);
    sourcePaths.set(id, path);
    add(stems, withoutExtension(path), id);
    const basename = path.slice(path.lastIndexOf('/') + 1);
    for (const name of new Set([basename, withoutExtension(basename)])) {
      const same = names.get(name);
      if (same) same.push(path); else names.set(name, [path]);
    }
  }
  const atPath = (path: string) => paths.get(path) ?? stems.get(path);
  /** `from` is the path of a source that isn't a note itself, such as a whiteboard. */
  return (target: string, sourceId: string, from?: string): string | undefined => {
    if (!target) return ids.has(sourceId) ? sourceId : undefined;
    if (ids.has(target)) return target;
    const path = target.replace(/^\//, '');
    const sourcePath = sourcePaths.get(sourceId) ?? from;
    if (sourcePath && !target.startsWith('/')) {
      const parts = sourcePath.split('/').slice(0, -1);
      for (const part of target.split('/')) {
        if (part === '..') {
          if (!parts.length) return undefined;
          parts.pop();
        } else if (part && part !== '.') parts.push(part);
      }
      const match = atPath(parts.join('/'));
      if (match !== undefined) return match ?? undefined;
    }
    const direct = atPath(path);
    if (direct !== undefined) return direct ?? undefined;
    if (sourcePath && !path.split('/').some(part => part === '..' || part === '.')) for (const folder of outerFolders(sourcePath)) {
      const match = atPath(`${folder}/${path}`);
      if (match !== undefined) return match ?? undefined;
    }
    if (target.startsWith('/') || path.includes('/')) return undefined;
    const nearest = nearestPath(names.get(path) ?? [], sourcePath ?? '');
    return nearest === undefined ? undefined : paths.get(nearest);
  };
}

export type WikiContext = { resolve: (target: string, source: string) => string | undefined; source: string };
export const wikiContext = Facet.define<WikiContext, WikiContext | undefined>({ combine: values => values[0] });
export const wikiCatalog = new Compartment();

export function unresolvedWiki(context: WikiContext | undefined, target: string) {
  return context !== undefined && context.resolve(target, context.source) === undefined;
}
