import { expect, it } from 'vitest';
import { workspaceShortcut } from './shortcuts';

type Key = Parameters<typeof workspaceShortcut>[0];
const key = (overrides: Partial<Key> = {}): Key => ({ key: '', code: '', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, isComposing: false, ...overrides });

it('separates in-note find, workspace search, focus mode, and fullscreen', () => {
  const f = { code: 'KeyF', key: 'f', metaKey: true };
  expect(workspaceShortcut(key(f), true)).toBe('find');
  expect(workspaceShortcut(key({ ...f, key: 'ƒ', shiftKey: true }), true)).toBe('search-all');
  expect(workspaceShortcut(key({ ...f, key: 'ƒ', altKey: true }), true)).toBe('focus-mode');
  expect(workspaceShortcut(key({ ...f, ctrlKey: true }), true)).toBe('fullscreen');
  expect(workspaceShortcut(key({ ...f, isComposing: true }), true)).toBeUndefined();
  expect(workspaceShortcut(key({ key: 'F', code: 'KeyF', ctrlKey: true, shiftKey: true }), false)).toBe('search-all');
});

it('distinguishes selecting a vault from opening an individual file', () => {
  for (const mac of [true, false]) {
    const o = { code: 'KeyO', key: 'o', metaKey: mac, ctrlKey: !mac };
    expect(workspaceShortcut(key(o), mac)).toBe('open-file');
    expect(workspaceShortcut(key({ ...o, shiftKey: true }), mac)).toBe('browse-file');
    expect(workspaceShortcut(key({ ...o, altKey: true, key: mac ? 'ø' : 'o' }), mac)).toBe('open-vault');
  }
});

it('opens the command palette without replacing Quick Open', () => {
  for (const mac of [true, false]) {
    const p = { key: 'p', code: 'KeyP', metaKey: mac, ctrlKey: !mac };
    const k = { ...p, key: 'k', code: 'KeyK' };
    expect(workspaceShortcut(key(k), mac)).toBe('command-palette');
    expect(workspaceShortcut(key({ ...k, shiftKey: true }), mac)).toBe('link');
    expect(workspaceShortcut(key({ ...k, isComposing: true }), mac)).toBeUndefined();
    expect(workspaceShortcut(key({ ...k, altKey: true }), mac)).toBeUndefined();
    expect(workspaceShortcut(key(p), mac)).toBe('quick-open');
    expect(workspaceShortcut(key({ ...p, shiftKey: true }), mac)).toBe('command-palette');
    expect(workspaceShortcut(key({ ...p, shiftKey: true, isComposing: true }), mac)).toBeUndefined();
  }
});

it('focuses the file tree only with the platform modifier and Shift+E', () => {
  for (const mac of [true, false]) {
    const e = { key: 'E', code: 'KeyE', shiftKey: true, metaKey: mac, ctrlKey: !mac };
    expect(workspaceShortcut(key(e), mac)).toBe('file-tree');
    expect(workspaceShortcut(key({ ...e, shiftKey: false }), mac)).toBeUndefined();
    expect(workspaceShortcut(key({ ...e, altKey: true }), mac)).toBeUndefined();
    expect(workspaceShortcut(key(e), !mac)).toBeUndefined();
  }
});

it('cycles tabs without taking over system window cycling or optional editing chords', () => {
  expect(workspaceShortcut(key({ key: 'Tab', ctrlKey: true }), true)).toBe('next-tab');
  expect(workspaceShortcut(key({ key: 'Tab', ctrlKey: true, shiftKey: true }), false)).toBe('previous-tab');
  expect(workspaceShortcut(key({ key: 'Tab', altKey: true }), true)).toBe('next-tab');
  expect(workspaceShortcut(key({ key: 'Tab', altKey: true }), false)).toBeUndefined();
  expect(workspaceShortcut(key({ key: 'Tab', metaKey: true }), true)).toBeUndefined();
  expect(workspaceShortcut(key({ key: 'z', metaKey: true }), true)).toBeUndefined();
});

it('supports platform window chords and keeps native OS shortcuts unclaimed', () => {
  expect(workspaceShortcut(key({ key: 'm', metaKey: true }), true)).toBe('minimize');
  for (const mac of [true, false]) {
    const mod = mac ? { metaKey: true } : { ctrlKey: true };
    expect(workspaceShortcut(key({ ...mod, key: 'w' }), mac)).toBe('close-tab');
    expect(workspaceShortcut(key({ ...mod, key: 't' }), mac)).toBe('new-tab');
    expect(workspaceShortcut(key({ ...mod, key: 'n' }), mac)).toBe('new-note');
    expect(workspaceShortcut(key({ ...mod, key: 'N', shiftKey: true }), mac)).toBe('new-board');
    expect(workspaceShortcut(key({ ...mod, key: ' ', code: 'Space', shiftKey: true }), mac)).toBeUndefined();
  }
  expect(workspaceShortcut(key({ key: 'q', ctrlKey: true }), false)).toBe('quit');
  expect(workspaceShortcut(key({ key: 'F11' }), false)).toBe('fullscreen');
  expect(workspaceShortcut(key({ key: 'F4', altKey: true }), false)).toBeUndefined();
  expect(workspaceShortcut(key({ key: 'h', metaKey: true }), true)).toBeUndefined();
});
