import { attachmentSpec } from './attachment-preview';
import { shownName } from './board-picture';
import { imageSpec } from './image-preview';
import type { NoteSummary, VaultCatalog } from './native';
import { baseName, nearestPath, outerFolders, parentPath } from './vault-tree';

export function isWorkbook(path?: string) { return /\.xlsx$/i.test(path ?? ''); }

export function attachmentTab(path: string) {
  if (isWorkbook(path)) return { kind: 'workbook' as const, mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  // Paths here are already decoded literal filenames, not Markdown destinations.
  const encoded = path.split('/').map(segment => encodeURIComponent(segment)).join('/');
  const image = imageSpec(encoded, '');
  if (image && 'mime' in image) return { kind: 'image' as const, mime: image.mime };
  return attachmentSpec(encoded, '', false);
}

export function catalogFiles(catalog: VaultCatalog): NoteSummary[] {
  const entry = (path: string, generic = false): NoteSummary => ({
    id: `attachment:${path}`, title: shownName(path), path, group: 'Workspace', attachment: true,
    ...(generic ? { generic: true } : {}),
    modifiedMs: catalog.attachmentTimes?.[path]?.modifiedMs ?? 0, createdMs: catalog.attachmentTimes?.[path]?.createdMs,
  });
  const generic = new Set(catalog.files);
  return [...catalog.notes,
    ...(catalog.attachments ?? []).filter(path => !generic.has(path) && attachmentTab(path)).map(path => entry(path)),
    ...[...generic].map(path => entry(path, true)),
  ];
}

/** Keep the identity of unchanged files, and of the whole list if nothing changed, so views only update what did. */
export function reuseFiles(previous: NoteSummary[], next: NoteSummary[]): NoteSummary[] {
  const known = new Map(previous.map(file => [file.id, file]));
  const files = next.map(file => {
    const old = known.get(file.id);
    return old && old.path === file.path && old.title === file.title && old.group === file.group &&
      old.modifiedMs === file.modifiedMs && old.createdMs === file.createdMs &&
      old.attachment === file.attachment && old.generic === file.generic ? old : file;
  });
  return files.length === previous.length && files.every((file, i) => file === previous[i]) ? previous : files;
}

/** Whether links resolve the same way in both lists. Timestamps don't matter. */
export function sameLinkTargets(previous: readonly NoteSummary[], next: readonly NoteSummary[]) {
  return previous === next || previous.length === next.length && next.every((file, i) => {
    const old = previous[i];
    return old === file || old.id === file.id && old.path === file.path && old.title === file.title && old.group === file.group &&
      old.attachment === file.attachment && old.generic === file.generic;
  });
}

export function attachmentResolver(files: readonly NoteSummary[]) {
  const paths = new Map<string, NoteSummary>();
  const names = new Map<string, string[]>();
  for (const file of files) {
    if (!file.attachment || !file.path) continue;
    paths.set(file.path, file);
    const name = baseName(file.path);
    const same = names.get(name);
    if (same) same.push(file.path); else names.set(name, [file.path]);
  }
  return (target: string, sourcePath: string, wiki: boolean) => {
    if (!target || target.startsWith('//') || /[:\\\p{Cc}]/u.test(target)) return;
    const rooted = target.startsWith('/');
    const resolve = (base: string) => {
      const parts = base ? base.split('/') : [];
      for (const part of target.split('/')) {
        if (!part || part === '.') continue;
        if (part === '..') { if (!parts.length) return; parts.pop(); }
        else if (part.startsWith('.')) return;
        else parts.push(part);
      }
      return paths.get(parts.join('/'));
    };
    const direct = (rooted ? undefined : resolve(parentPath(sourcePath))) ?? resolve('');
    if (direct) return direct;
    if (!target.split('/').includes('..')) for (const folder of outerFolders(sourcePath)) {
      const found = resolve(folder);
      if (found) return found;
    }
    const name = rooted ? target.slice(1) : target;
    const path = wiki && !name.includes('/') ? nearestPath(names.get(name) ?? [], sourcePath) : undefined;
    return path === undefined ? undefined : paths.get(path);
  };
}
