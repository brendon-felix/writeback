import { boardColors, type BoardColor } from './board';

export type BoardShortcut = 'select' | 'draw' | 'line' | 'arrow' | 'shape' | 'rectangle' | 'ellipse' | 'erase' | 'thinner' | 'thicker' | 'fit' | 'template' | 'save-template' | { color: BoardColor };
type Key = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'> & Partial<Pick<KeyboardEvent, 'getModifierState'>>;

// Plain letters start text on a board, so the letters other whiteboards use need Alt here.
// E, I, N and U are left out: with Option they begin an accent on a Mac.
const letters: Record<string, BoardShortcut> = {
  v: 'select', d: 'draw', p: 'draw', l: 'line', a: 'arrow', s: 'shape', r: 'rectangle', o: 'ellipse', x: 'erase', '[': 'thinner', ']': 'thicker', 0: 'fit', t: 'template',
};
const codes: Record<string, string> = { BracketLeft: '[', BracketRight: ']' };
const colors = Object.keys(boardColors) as BoardColor[];

export function boardShortcut(event: Key, mac: boolean): BoardShortcut | undefined {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
  if (!mac && event.getModifierState?.('AltGraph')) return;
  // Option changes the character typed on a Mac, so go by the key itself.
  const key = !mac && /^[a-z]$/i.test(event.key) ? event.key.toLowerCase() : codes[event.code] ?? /^(?:Key|Digit)(.)$/.exec(event.code)?.[1].toLowerCase() ?? '';
  if (event.shiftKey) return key === 't' ? 'save-template' : undefined;
  if (/^[1-9]$/.test(key)) return colors[Number(key) - 1] && { color: colors[Number(key) - 1] };
  return Object.hasOwn(letters, key) ? letters[key] : undefined;
}
