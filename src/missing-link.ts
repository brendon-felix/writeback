import type { NoteSummary } from './native';
import { baseName, joinPath, noteName, parentPath } from './vault-tree';
import { wikiResolver } from './wiki-links';

const markdownExtension = /\.(?:md|markdown)$/i;
const visibleComponent = (part: string) => !!part && !part.startsWith('.') && !/[:\\\p{Cc}]/u.test(part);
const folded = (path: string) => path.normalize('NFC').toLowerCase();
const stem = (name: string) => name.replace(markdownExtension, '');

// Keep the new component compatible with the native vault name checks and
// portable across filesystems. Existing folder components need only be visible.
function validName(name: string) {
  const device = name.split('.')[0].trimEnd();
  return name === name.trim() && !/[<>"|?*]/.test(name) && new TextEncoder().encode(name).length <= 255
    && !/^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[0-9¹²³])$/i.test(device);
}

/** Resolve an already-parsed link target without modifying the source. Bare wikilinks can use the configured default. */
export function missingLinkDestination(notes: NoteSummary[], sourceId: string, target: string, defaultFolder?: string): { folder: string; name: string } | undefined {
  const source = notes.find(note => note.id === sourceId);
  if (source?.group !== 'Workspace' || source.attachment || !source.path
    || !markdownExtension.test(source.path) || !source.path.split('/').every(visibleComponent)) return;

  const sourceFolder = parentPath(source.path);
  const path = target.replace(/^(?:\/|\.\/)/, '');
  if (!path.split('/').every(visibleComponent)) return;
  if ((target.startsWith('/') || path.includes('/')) && parentPath(path) !== sourceFolder) return;
  const folder = target.includes('/') ? sourceFolder : defaultFolder ?? sourceFolder;
  const basename = baseName(path);
  // Treat any non-Markdown extension as a file reference, not a missing note.
  if (!validName(basename) || (basename.includes('.') && !markdownExtension.test(basename))) return;
  const name = noteName(basename);
  if (!validName(name)) return;

  const markdown = notes.filter(note => !note.attachment);
  if (wikiResolver(markdown, true)(target, sourceId) !== undefined || notes.some(note => note.id === target)) return;

  const destination = joinPath(folder, name);
  const destinationKey = folded(destination);
  const names = new Set([folded(name), folded(stem(name))]);
  if (notes.some(note => {
    if (note.group !== 'Workspace' || !note.path) return false;
    const path = folded(note.path);
    if (path === destinationKey || path.startsWith(`${destinationKey}/`)) return true;
    // Even a qualified creation can make other unqualified links ambiguous.
    const basename = baseName(path);
    return !note.attachment && (names.has(basename) || names.has(stem(basename)));
  })) return;

  // Use an ID that can't also match the input as a direct ID lookup.
  const ids = new Set(notes.map(note => note.id));
  let id = '\0';
  while (ids.has(id)) id += '\0';
  const candidate = { id, title: stem(name), group: 'Workspace' as const, path: destination, modifiedMs: 0 };
  if (wikiResolver([...markdown, candidate], true)(target, sourceId) === id) return { folder, name };
}
