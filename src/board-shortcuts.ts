import { boardColors, type BoardColor } from './board';

export type BoardShortcut = 'select' | 'text' | 'draw' | 'line' | 'arrow' | 'shape' | 'rectangle' | 'ellipse' | 'erase' | 'thinner' | 'thicker' | 'fit' | 'template' | 'save-template' | { color: BoardColor };
type Key = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'> & Partial<Pick<KeyboardEvent, 'getModifierState'>>;

// The letters most whiteboards share. The board asks only while no text is being written.
const keys: Record<string, BoardShortcut> = {
  v: 'select', t: 'text', p: 'draw', d: 'draw', l: 'line', a: 'arrow', s: 'shape', r: 'rectangle', o: 'ellipse', e: 'erase', '[': 'thinner', ']': 'thicker',
};
const brackets: Record<string, string> = { BracketLeft: '[', BracketRight: ']' };
const colors = Object.keys(boardColors) as BoardColor[];

/** The character a key stands for. Layouts without Latin letters, or with other characters on these keys, go by the key's place. */
function named({ key, code }: Key): string {
  if (/^[a-z\d[\]]$/i.test(key)) return key.toLowerCase();
  const digit = /^Digit(\d)$/.exec(code)?.[1];
  if (digit) return digit;
  return /^[\x20-\x7e]$/.test(key) ? '' : brackets[code] ?? /^Key(.)$/.exec(code)?.[1].toLowerCase() ?? '';
}

export function boardShortcut(event: Key, mac: boolean): BoardShortcut | undefined {
  if (event.ctrlKey || event.metaKey || event.isComposing || !mac && event.getModifierState?.('AltGraph')) return;
  // Templates aren't tools, so they keep a modifier. Option changes the character typed on a Mac.
  if (event.altKey) return named(event) === 't' ? event.shiftKey ? 'save-template' : 'template' : undefined;
  if (event.shiftKey) return event.code === 'Digit1' ? 'fit' : undefined;
  const key = named(event);
  if (/^[1-9]$/.test(key)) return colors[Number(key) - 1] && { color: colors[Number(key) - 1] };
  return Object.hasOwn(keys, key) ? keys[key] : undefined;
}
