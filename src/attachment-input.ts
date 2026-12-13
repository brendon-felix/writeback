import type { ChangeDesc, Text } from '@codemirror/state';

const extensions = /\.(avif|bmp|gif|jpe?g|png|svg|webp|3gp|flac|m4a|mp3|ogg|wav|mkv|mov|mp4|ogv|webm|pdf|canvas)$/i;
const imageMimes: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/avif': 'avif', 'image/svg+xml': 'svg' };

export function attachmentFilename(file: Pick<File, 'name' | 'type'>, clipboard: boolean) {
  if (extensions.test(file.name)) return file.name;
  const ext = clipboard && Object.hasOwn(imageMimes, file.type) ? imageMimes[file.type] : undefined;
  if (ext && (!file.name || !file.name.includes('.'))) return `Pasted image.${ext}`;
  throw new Error('Choose an image, audio, video, PDF, or Canvas file.');
}

export function attachmentMarkup(path: string) {
  const segments = path.split('/');
  // Ordinary Obsidian paths stay readable. Use a standard Markdown destination
  // when a literal filename contains a wikilink delimiter.
  if (!/[#[\]|]/.test(path) && segments.every(part => part === part.trim())) return `![[/${path}]]`;
  const escaped = segments.map(part => encodeURIComponent(part).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
  return `![](/${escaped})`;
}

export type InsertRange = { from: number; to: number };

export function mapAttachmentRange(range: InsertRange, changes: ChangeDesc): InsertRange {
  const from = changes.mapPos(range.from, 1);
  return { from, to: range.from === range.to ? from : Math.max(from, changes.mapPos(range.to, -1)) };
}

export function attachmentInsertion(doc: Text, range: InsertRange, paths: string[]) {
  return fileBlockInsertion(doc, range, [...new Set(paths)].map(attachmentMarkup));
}

export function fileBlockInsertion(doc: Text, range: InsertRange, markup: string[]) {
  const before = doc.lineAt(range.from);
  const after = doc.lineAt(range.to);
  const start = range.from > before.from ? '\n\n' : '';
  const end = range.to < after.to ? '\n\n' : '\n';
  return start + markup.join('\n\n') + end;
}

export function containsFiles(transfer: DataTransfer | null) {
  return !!transfer && (transfer.files.length > 0 || Array.from(transfer.types).includes('Files'));
}
