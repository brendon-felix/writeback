// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { expect, it } from 'vitest';
import { boardInput } from './board-input';

function board(text = '', at = text.length, writing = true) {
  let typed = text;
  const input = boardInput(document.createElement('div'), next => { typed = next; }, () => {}, () => writing);
  input.load(text, at);
  const { view } = input;
  return {
    view,
    type(keys: string) {
      for (const char of keys) {
        const { from, to } = view.state.selection.main;
        const insert = () => view.state.update(view.state.replaceSelection(char), { userEvent: 'input.type' });
        if (!view.state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, char, insert))) view.dispatch(insert());
      }
    },
    key(key: string, keys: KeyboardEventInit = {}) {
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...keys }));
    },
    now: () => [typed, view.state.selection.main.head],
  };
}

it('pairs delimiters, steps past closers and deletes both', () => {
  const { view, type, key, now } = board();
  type('(');
  expect(now()).toEqual(['()', 1]);
  key('Backspace');
  expect(now()).toEqual(['', 0]);
  type('[[A]]');
  expect(now()).toEqual(['[[A]]', 5]);
  view.destroy();
});

it('wraps a selection, undone in one step', () => {
  const { view, type, now } = board('word');
  view.dispatch({ selection: { anchor: 0, head: 4 } });
  type('*');
  expect(now()[0]).toBe('*word*');
  undo(view);
  expect(now()[0]).toBe('word');
  view.destroy();
});

it('sets heading levels', () => {
  const { view, key, now } = board('Title');
  key('2', { ctrlKey: true, code: 'Digit2' });
  expect(now()[0]).toBe('## Title');
  view.destroy();
});

it('adds nothing while no text is being written', () => {
  const { view, type, key, now } = board('', 0, false);
  type('(');
  key('1', { ctrlKey: true, code: 'Digit1' });
  expect(now()).toEqual(['', 0]);
  view.destroy();
});
