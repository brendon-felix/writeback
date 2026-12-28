import { expect, it } from 'vitest';
import { boardShortcut } from './board-shortcuts';

type Key = Parameters<typeof boardShortcut>[0];
const key = (overrides: Partial<Key>): Key => ({ key: '', code: '', ctrlKey: false, altKey: true, shiftKey: false, metaKey: false, isComposing: false, ...overrides });

it('chooses whiteboard tools with Alt, whatever Option would type', () => {
  expect(boardShortcut(key({ key: '√', code: 'KeyV' }), true)).toBe('select');
  expect(boardShortcut(key({ key: 'v', code: 'KeyV' }), false)).toBe('select');
  expect(boardShortcut(key({ key: 'a', code: 'KeyQ' }), false)).toBe('arrow'); // AZERTY
  expect(boardShortcut(key({ key: '“', code: 'BracketLeft' }), true)).toBe('thinner');
  expect(boardShortcut(key({ key: '™', code: 'Digit2' }), true)).toEqual({ color: 'red' });
  expect(boardShortcut(key({ key: 'º', code: 'Digit0' }), true)).toBe('fit');
});

it('leaves typing, accents and other chords alone', () => {
  for (const extra of [{ altKey: false }, { ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }]) {
    expect(boardShortcut(key({ key: 'v', code: 'KeyV', ...extra }), false)).toBeUndefined();
  }
  for (const code of ['KeyE', 'KeyI', 'KeyN', 'KeyU', 'Digit9']) expect(boardShortcut(key({ key: 'Dead', code }), true)).toBeUndefined();
  expect(boardShortcut(key({ key: 'v', code: 'KeyV', getModifierState: name => name === 'AltGraph' }), false)).toBeUndefined();
});
