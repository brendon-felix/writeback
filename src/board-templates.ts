import { isBoard, type BoardItem } from './board';
import { attachmentNameParts } from './attachment-names';
import { changeLinks } from './board-text';
import type { NoteSummary } from './native';
import { baseName, parentPath } from './vault-tree';

// A template is an ordinary whiteboard kept in the templates folder. Inserting one copies its items.

/** The whiteboards in the templates folder and its subfolders. */
export function boardTemplates(files: readonly NoteSummary[], folder: string): NoteSummary[] {
  const within = `${folder.toLowerCase()}/`;
  return files.filter(file => file.attachment && !file.generic && file.group === 'Workspace' && isBoard(file.path) && file.path!.toLowerCase().startsWith(within))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
}

/** Whether a template's filename is taken. Only the folder itself counts, since subfolders have names of their own. */
export function templateExists(name: string, files: readonly NoteSummary[], folder: string) {
  return files.some(({ path }) => path && parentPath(path).toLowerCase() === folder.toLowerCase() && baseName(path).toLowerCase() === name.toLowerCase());
}

/** The filename to suggest, numbered if it is taken. */
export function freeTemplateName(name: string, files: readonly NoteSummary[], folder: string) {
  const { stem, suffix } = attachmentNameParts(name);
  let free = name;
  for (let n = 2; templateExists(free, files, folder); n++) free = `${stem} ${n}${suffix}`;
  return free;
}

/** Keep links pointing at the same files when items move to a board in another folder. `resolve` finds the file a link means on a board at `location`. */
export function rebaseLinks(items: readonly BoardItem[], from: string, to: string, resolve: (target: string, wiki: boolean, location: string) => string | undefined): BoardItem[] {
  if (parentPath(from) === parentPath(to)) return [...items];
  return items.map(item => {
    if (item.type !== 'text') return item;
    const text = changeLinks(item.text, (target, wiki) => {
      const path = resolve(target, wiki, from);
      if (!path || resolve(target, wiki, to) === path) return;
      const bare = path.replace(/\.(?:md|markdown)$/i, '');
      return [`/${bare}`, `/${path}`].find(choice => !(wiki && /[#\[\]|]/.test(choice)) && resolve(choice, wiki, to) === path);
    });
    return text === item.text ? item : { ...item, text };
  });
}
