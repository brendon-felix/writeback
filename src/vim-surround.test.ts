// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { history } from '@codemirror/commands';
import { EditorState, Prec } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { Vim, getCM, vim } from '@replit/codemirror-vim';
import { vimSurround } from './vim-surround';

let editor: EditorView | undefined;
afterEach(() => editor?.destroy());

function open(doc: string, anchor = 0, modal = true) {
  const state = EditorState.create({ doc, selection: { anchor }, extensions: [
    history(), EditorState.allowMultipleSelections.of(true), ...(modal ? [Prec.high(vim()), vimSurround()] : []),
  ] });
  return editor = new EditorView({ parent: document.body, state });
}

function press(view: EditorView, ...keys: string[]) {
  for (const key of keys) view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
    key, bubbles: true, cancelable: true, shiftKey: /^[A-Z]$/.test(key),
  }));
}

it('wraps the current line inline without moving indentation or trailing whitespace', () => {
  const view = open('  hello world  \nnext', 7);
  press(view, ...'yss{');
  expect(view.state.sliceDoc()).toBe('  { hello world }  \nnext');
  expect(view.state.selection.main.head).toBe(2);
  press(view, 'u');
  expect(view.state.sliceDoc()).toBe('  hello world  \nnext');
});

it('wraps counted lines as one inline surround and leaves yy unchanged', () => {
  const view = open('  one\n  two \nthree');
  press(view, 'y', 'y');
  expect(Vim.getRegisterController().getRegister('"').toString()).toBe('  one\n');
  press(view, ...'2yss)');
  expect(view.state.sliceDoc()).toBe('  (one\n  two) \nthree');
});

it.each([['(', '( hello )'], [')', '(hello)'], ['"', '"hello"'], ['`', '`hello`']])('supports Visual S%s and leaves Visual mode', (key, result) => {
  const view = open('hello world');
  press(view, 'v', 'e', 'S', key);
  expect(view.state.sliceDoc()).toBe(`${result} world`);
  expect(getCM(view)?.state.vim?.visualMode).toBe(false);
});

it('wraps backwards visual selections and Unicode characters', () => {
  const view = open('🙂hi then', 3);
  press(view, 'v', '0', 'S', ']');
  expect(view.state.sliceDoc()).toBe('[🙂hi] then');
});

it.each(['2ysw)', 'ys2w)'])('respects Vim motion counts with %s', keys => {
  const view = open('one two three');
  press(view, ...keys);
  expect(view.state.sliceDoc()).toBe('(one two) three');
});

it('supports a Vim text object, dot repeat, and preserves yank registers', () => {
  const view = open('alpha beta gamma');
  press(view, 'y', 'w');
  const unnamed = () => Vim.getRegisterController().getRegister('"').toString();
  expect(unnamed()).toBe('alpha ');
  press(view, 'w', ...'ysiw)', 'W', '.');
  expect(view.state.sliceDoc()).toBe('alpha (beta) (gamma)');
  expect(unnamed()).toBe('alpha ');
});

it('wraps a visual line selection on separate lines', () => {
  const view = open('  hello\n  world\nnext');
  press(view, 'V', '2', 'G', 'S', '{');
  expect(view.state.sliceDoc()).toBe('  {\n  hello\n  world\n  }\nnext');
});

it('wraps the last selected line without introducing a trailing newline', () => {
  const view = open('  hello\n  world');
  press(view, 'V', '2', 'G', 'S', '{');
  expect(view.state.sliceDoc()).toBe('  {\n  hello\n  world\n  }');
});

it('wraps each row of a Visual Block', () => {
  const view = open('abc\ndef\nghi');
  view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'v', ctrlKey: true, bubbles: true, cancelable: true }));
  press(view, '2', 'G', 'S', ')');
  expect(view.state.sliceDoc()).toBe('(a)bc\n(d)ef\nghi');
});

it('changes and deletes surrounding delimiters without modifying registers', () => {
  const view = open('a "hello" z', 4);
  press(view, ...'cs"[');
  expect(view.state.sliceDoc()).toBe('a [ hello ] z');
  press(view, ...'ds[');
  expect(view.state.sliceDoc()).toBe('a hello z');
  press(view, 'u');
  expect(view.state.sliceDoc()).toBe('a [ hello ] z');
});

it('respects nested delimiter counts', () => {
  const view = open('((x))', 2);
  press(view, ...'2ds)');
  expect(view.state.sliceDoc()).toBe('(x)');
  expect(view.state.selection.main.head).toBe(0);
});

it('cancels a pending surround and restores ordinary normal-mode commands', () => {
  const view = open('hello');
  press(view, ...'yss', 'Escape', 'x');
  expect(view.state.sliceDoc()).toBe('ello');
  press(view, ...'ds)', 'x');
  expect(view.state.sliceDoc()).toBe('llo');
});

it('keeps escaped quotes inside the replaced pair', () => {
  const view = open('"one \\"two\\""', 5);
  press(view, ...'cs")');
  expect(view.state.sliceDoc()).toBe('(one \\"two\\")');
});

it('consumes both change delimiters when no surround is found', () => {
  const view = open('hello');
  press(view, ...'cs)%');
  expect(view.state.sliceDoc()).toBe('hello');
  press(view, 'x');
  expect(view.state.sliceDoc()).toBe('ello');
});

it('cancels a pending wrap if an external edit changes its range', () => {
  const view = open('hello');
  press(view, ...'yss');
  view.dispatch({ changes: { from: 0, insert: 'new ' } });
  press(view, ')');
  expect(view.state.sliceDoc()).toBe('new hello');
});

it('leaves a modeless editor alone', () => {
  const view = open('hello', 0, false);
  press(view, ...'yss{');
  expect(view.state.sliceDoc()).toBe('hello');
});
