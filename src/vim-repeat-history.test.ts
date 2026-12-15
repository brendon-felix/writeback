// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { history } from '@codemirror/commands';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { vimEditing } from './editor';

let editor: EditorView | undefined;
afterEach(() => {
  editor?.destroy();
  vi.useRealTimers();
});

function open(doc: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  return editor = new EditorView({ parent: document.body, state: EditorState.create({ doc, extensions: [history(), vimEditing] }) });
}

function key(view: EditorView, key: string, repeat = false, type = 'keydown') {
  view.contentDOM.dispatchEvent(new KeyboardEvent(type, { key, repeat, shiftKey: key === '>', bubbles: true, cancelable: true }));
}

it('undoes and redoes a held x as one edit, even across the history timeout', () => {
  const view = open('abcdef');
  key(view, 'x');
  vi.setSystemTime(Date.now() + 1000);
  key(view, 'x', true);
  key(view, 'x', true);
  key(view, 'x', false, 'keyup');
  expect(view.state.sliceDoc()).toBe('def');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('abcdef');
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true }));
  expect(view.state.sliceDoc()).toBe('def');
});

it('groups commands that start editing only when the key repeats', () => {
  const view = open('a\nb\nc\nd');
  key(view, 'd');
  key(view, 'd', true);
  key(view, 'd', true);
  vi.setSystemTime(Date.now() + 1000);
  key(view, 'd', true);
  key(view, 'd', false, 'keyup');
  expect(view.state.sliceDoc()).toBe('c\nd');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('a\nb\nc\nd');
});

it('also groups repeated indentation commands', () => {
  const view = open('text');
  key(view, '>');
  key(view, '>', true);
  key(view, '>', true);
  vi.setSystemTime(Date.now() + 1000);
  key(view, '>', true);
  key(view, '>', false, 'keyup');
  expect(view.state.sliceDoc()).toBe('    text');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('text');
});

it('does not combine successive presses of the same key', () => {
  const view = open('abcdef');
  key(view, 'x');
  key(view, 'x', true);
  key(view, 'x', false, 'keyup');
  key(view, 'x');
  key(view, 'x', false, 'keyup');
  expect(view.state.sliceDoc()).toBe('def');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('cdef');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('abcdef');
});

it('does not join an unrelated edit made between repeat events', () => {
  const view = open('abcdef');
  key(view, 'x');
  view.dispatch({ changes: { from: 5, insert: '!' }, userEvent: 'input.paste' });
  key(view, 'x', true);
  key(view, 'x', false, 'keyup');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('bcdef!');
  key(view, 'u');
  expect(view.state.sliceDoc()).toBe('bcdef');
});
