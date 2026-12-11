export type WorkspaceShortcut = 'search-all' | 'find' | 'find-next' | 'find-previous' | 'settings' | 'focus-mode'
  | 'new-tab' | 'next-tab' | 'previous-tab' | 'open-file' | 'browse-file' | 'quick-open' | 'link' | 'save' | 'refresh'
  | 'sidebar' | 'capture' | 'capture-fallback' | 'fullscreen' | 'minimize' | 'close-tab' | 'quit';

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
  if (alt) return !shift && letter === 'f' ? 'focus-mode' : undefined;
  if (letter === 'f') return shift ? 'search-all' : 'find';
  if (letter === 'g') return shift ? 'find-previous' : 'find-next';
  if (letter === 'o') return shift ? 'browse-file' : 'open-file';
  if (shift && (code === 'Space' || key === ' ')) return 'capture-fallback';
  if (shift) return;
  switch (letter) {
    case ',': return 'settings';
    case 'p': return 'quick-open';
    case 'k': return 'link';
    case 's': return 'save';
    case 'r': return 'refresh';
    case 'b': return 'sidebar';
    case 'n': return 'capture';
    case 'm': return mac ? 'minimize' : undefined;
    case 't': return 'new-tab';
    case 'w': return 'close-tab';
    case 'q': return 'quit';
  }
}
