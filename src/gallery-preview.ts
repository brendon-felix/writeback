import { propertyBlock } from './properties';

export type GalleryLine = { kind: 'heading' | 'quote' | 'text'; text: string };

// Cards are inert excerpts: no HTML, links, embeds, or editor instances.
export function galleryExcerpt(markdown: string): GalleryLine[] {
  const start = propertyBlock(markdown)?.end ?? 0;
  const body = markdown.slice(start, start + 3600);
  const result: GalleryLine[] = [];
  let fence: string | undefined;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trim();
    const delimiter = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (delimiter && delimiter[1].startsWith(fence) && !delimiter[2].trim()) fence = undefined;
      continue;
    }
    if (delimiter) { fence = delimiter[1]; continue; }
    if (!line || /^(?:(?:[-*_]\s*){3,}|=+)$/.test(line)) continue;
    const kind = /^#{1,6}\s/.test(line) ? 'heading' : /^>\s?/.test(line) ? 'quote' : 'text';
    const clean = line.replace(/^#{1,6}\s+|^>\s?/g, '')
      .replace(/^(?:[-*+]\s+)\[([ xX])\]\s+/, (_, checked: string) => checked === ' ' ? '☐ ' : '☑ ')
      .replace(/^[-*+]\s+/, '• ')
      .replace(/!?\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, target: string, label?: string) => label ?? target)
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(\*\*|__|~~|`)(\S(?:.*?\S)?)\1/g, '$2')
      .trim();
    if (!clean) continue;
    result.push({ kind, text: clean.length > 200 ? `${clean.slice(0, 199)}…` : clean });
    if (result.length === 6) break;
  }
  return result;
}
