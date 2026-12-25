import type { FolderEntry } from './native';
import { fileFormat } from './source-formats';

export type FileChoice = FolderEntry & { matches: ReadonlySet<number> };

/** Splits typed text into the folder to list and the filter for its entries. */
export function splitPath(text: string, windows = false): { folder: string; filter: string } {
  const at = Math.max(text.lastIndexOf('/'), windows ? text.lastIndexOf('\\') : -1);
  const folder = text.slice(0, at + 1);
  const filter = text.slice(at + 1);
  return filter === '..' || (filter === '~' && !folder) ? { folder: `${text}/`, filter: '' } : { folder, filter };
}

function match(name: string, filter: string): { rank: number; matches: Set<number> } | undefined {
  const text = name.toLowerCase();
  const wanted = filter.toLowerCase();
  const at = text.indexOf(wanted);
  if (at >= 0) {
    const rank = name === filter ? 0 : text === wanted ? 1 : at === 0 ? 2 : 3;
    return { rank, matches: new Set(Array.from(wanted, (_, i) => at + i)) };
  }
  const matches = new Set<number>();
  let from = 0;
  for (const character of wanted) {
    const index = text.indexOf(character, from);
    if (index < 0) return;
    matches.add(index);
    from = index + character.length;
  }
  return { rank: 4, matches };
}

/** Keeps the listing's folders-first order among equally good matches. */
export function filterEntries(entries: FolderEntry[], filter: string): FileChoice[] {
  if (!filter) return entries.map(entry => ({ ...entry, matches: new Set<number>() }));
  return entries
    .flatMap(entry => {
      const found = match(entry.name, filter);
      return found ? [{ rank: found.rank, choice: { ...entry, matches: found.matches } }] : [];
    })
    .sort((a, b) => a.rank - b.rank)
    .map(({ choice }) => choice);
}

export type FileKind = 'folder' | 'markdown' | 'text' | 'data' | 'table' | 'shell' | 'code' | 'image' | 'audio' | 'video' | 'archive' | 'other';
const kinds: [FileKind, RegExp][] = [
  ['image', /\.(png|jpe?g|gif|webp|svg|avif|heic|bmp|ico|icns|tiff?)$/i],
  ['audio', /\.(mp3|wav|m4a|flac|ogg|opus|aac)$/i],
  ['video', /\.(mp4|mov|mkv|webm|avi|m4v)$/i],
  ['archive', /\.(zip|gz|tgz|xz|bz2|zst|7z|rar|tar|dmg)$/i],
  ['table', /\.(csv|tsv|xlsx?|ods)$/i],
  ['shell', /\.(sh|bash|zsh|fish|nu|ps1|bat|cmd)$/i],
  ['data', /\.(jsonc?|jsonl|ndjson|ya?ml|toml|lock|ini|conf|plist)$/i],
  ['text', /\.(pdf|docx?|rtf|log)$/i],
];

export function fileKind({ name, folder }: Pick<FolderEntry, 'name' | 'folder'>): FileKind {
  if (folder) return 'folder';
  const kind = kinds.find(([, pattern]) => pattern.test(name))?.[0];
  if (kind) return kind;
  const format = fileFormat(name);
  return format === 'markdown' || format === 'text' ? format : format ? 'code' : 'other';
}
