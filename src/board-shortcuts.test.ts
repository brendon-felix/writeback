import { expect, it } from 'vitest';
import { boardShortcut } from './board-shortcuts';

type Key = Parameters<typeof boardShortcut>[0];
const key = (overrides: Partial<Key>): Key => ({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, ...overrides });

it('chooses whiteboard tools with single keys', () => {
  const tools = { v: 'select', t: 'text', p: 'draw', d: 'draw', l: 'line', a: 'arrow', s: 'shape', r: 'rectangle', o: 'ellipse', e: 'erase' };
  for (const [letter, tool] of Object.entries(tools)) for (const mac of [true, false]) expect(boardShortcut(key({ key: letter, code: `Key${letter.toUpperCase()}` }), mac)).toBe(tool);
  expect(boardShortcut(key({ key: 'V', code: 'KeyV' }), true)).toBe('select'); // Caps Lock.
  expect(boardShortcut(key({ key: '[', code: 'BracketLeft' }), true)).toBe('thinner');
  expect(boardShortcut(key({ key: '2', code: 'Digit2' }), true)).toEqual({ color: 'red' });
  expect(boardShortcut(key({ key: '!', code: 'Digit1', shiftKey: true }), true)).toBe('fit');
});

it('follows other keyboard layouts', () => {
  expect(boardShortcut(key({ key: 'a', code: 'KeyQ' }), false)).toBe('arrow'); // AZERTY
  expect(boardShortcut(key({ key: 'é', code: 'Digit2' }), false)).toEqual({ color: 'red' });
  expect(boardShortcut(key({ key: 'ü', code: 'BracketLeft' }), false)).toBe('thinner'); // QWERTZ
  expect(boardShortcut(key({ key: 'м', code: 'KeyV' }), true)).toBe('select'); // Cyrillic
  expect(boardShortcut(key({ key: '.', code: 'KeyE' }), true)).toBeUndefined(); // Dvorak
});

it('keeps Alt for templates, whatever Option would type', () => {
  expect(boardShortcut(key({ key: '†', code: 'KeyT', altKey: true }), true)).toBe('template');
  expect(boardShortcut(key({ key: 'ˇ', code: 'KeyT', altKey: true, shiftKey: true }), true)).toBe('save-template');
  expect(boardShortcut(key({ key: 'T', code: 'KeyT', altKey: true, shiftKey: true }), false)).toBe('save-template');
  expect(boardShortcut(key({ key: '√', code: 'KeyV', altKey: true }), true)).toBeUndefined();
});

it('leaves other chords and compositions alone', () => {
  for (const extra of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { isComposing: true }]) {
    expect(boardShortcut(key({ key: 'v', code: 'KeyV', ...extra }), false)).toBeUndefined();
  }
  for (const [name, code] of [['i', 'KeyI'], ['9', 'Digit9'], [' ', 'Space'], ['Enter', 'Enter'], ['Escape', 'Escape']]) expect(boardShortcut(key({ key: name, code }), true)).toBeUndefined();
  expect(boardShortcut(key({ key: 'v', code: 'KeyV', getModifierState: name => name === 'AltGraph' }), false)).toBeUndefined();
});
