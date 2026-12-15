import { attachmentSpec } from './attachment-preview';
import { imageSpec } from './image-preview';
import type { NoteSummary, VaultCatalog } from './native';
import { baseName, parentPath } from './vault-tree';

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
    id: `attachment:${path}`, title: baseName(path), path, group: 'Workspace', attachment: true,
    ...(generic ? { generic: true } : {}),
    modifiedMs: catalog.attachmentTimes?.[path]?.modifiedMs ?? 0, createdMs: catalog.attachmentTimes?.[path]?.createdMs,
  });
  const generic = new Set(catalog.files);
  return [...catalog.notes,
    ...(catalog.attachments ?? []).filter(path => !generic.has(path) && attachmentTab(path)).map(path => entry(path)),
    ...[...generic].map(path => entry(path, true)),
  ];
}

export function attachmentResolver(files: readonly NoteSummary[]) {
  const paths = new Map<string, NoteSummary>();
  const names = new Map<string, NoteSummary | null>();
  for (const file of files) {
    if (!file.attachment || !file.path) continue;
    paths.set(file.path, file);
    const name = baseName(file.path);
    names.set(name, names.has(name) ? null : file);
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
    return (rooted ? resolve('') : resolve(parentPath(sourcePath)) ?? resolve('')
      ?? (wiki && !target.includes('/') ? names.get(target) : undefined)) ?? undefined;
  };
}
