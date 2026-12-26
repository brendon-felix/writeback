export type WorkspaceShortcut = 'search-all' | 'find' | 'find-next' | 'find-previous' | 'settings' | 'focus-mode'
  | 'new-tab' | 'next-tab' | 'previous-tab' | 'open-file' | 'browse-file' | 'open-vault' | 'quick-open' | 'link' | 'save' | 'refresh'
  | 'command-palette' | 'sidebar' | 'file-tree' | 'new-note' | 'new-board' | 'add-property' | 'fullscreen' | 'minimize' | 'close-tab' | 'quit';

type Key = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'>
  & Partial<Pick<KeyboardEvent, 'getModifierState'>>;

export function workspaceShortcut(event: Key, mac: boolean): WorkspaceShortcut | undefined {
  const { key, code, ctrlKey: ctrl, metaKey: meta, altKey: alt, shiftKey: shift } = event;
  if (event.isComposing || key === 'Process' || event.getModifierState?.('AltGraph')) return;
  if (key === 'Tab' && !meta && ((ctrl && !alt) || (mac && alt && !ctrl))) return shift ? 'previous-tab' : 'next-tab';
  if (!mac && !meta && !alt && !ctrl && key === 'F11' && !shift) return 'fullscreen';
  if (!mac && !meta && !alt && !ctrl && key === 'F3') return shift ? 'find-previous' : 'find-next';
  const letter = /^Key[A-Z]$/.test(code) ? code.at(-1)?.toLowerCase() : key.toLowerCase();
  if (mac && meta && ctrl && !alt && !shift && letter === 'f') return 'fullscreen';
  if (!(mac ? meta && !ctrl : ctrl && !meta)) return;
  if (alt) {
    if (shift) return;
    if (letter === 'f') return 'focus-mode';
    if (letter === 'o') return 'open-vault';
    return;
  }
  if (letter === 'f') return shift ? 'search-all' : 'find';
  if (letter === 'g') return shift ? 'find-previous' : 'find-next';
  if (letter === 'o') return shift ? 'browse-file' : 'open-file';
  if (shift && letter === 'e') return 'file-tree';
  if (shift && letter === 'p') return 'command-palette';
  if (shift && letter === 'n') return 'new-board';
  if (letter === 'k') return shift ? 'link' : 'command-palette';
  if (shift) return;
  switch (letter) {
    case ',': return 'settings';
    case ';': return 'add-property';
    case 'p': return 'quick-open';
    case 's': return 'save';
    case 'r': return 'refresh';
    case 'b': return 'sidebar';
    case 'n': return 'new-note';
    case 'm': return mac ? 'minimize' : undefined;
    case 't': return 'new-tab';
    case 'w': return 'close-tab';
    case 'q': return 'quit';
  }
}
