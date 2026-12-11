// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { newEditorState } from './editor';

let editor: EditorView | undefined;
afterEach(() => editor?.destroy());
function open(text: string, head: number, anchor = head, modal = false) {
  return editor = new EditorView({ parent: document.body, state: newEditorState(text, { anchor, head }, true, modal, { onUpdate() {}, follow() {} }) });
}
function press(view: EditorView, key: string, keyCode: number) {
  const event = new KeyboardEvent('keydown', { key, keyCode, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

it.each([0, 3, 5])('indents relative to the preceding line from caret offset %i, only once', offset => {
  const text = '  above\nbelow';
  const view = open(text, 8 + offset);
  expect(press(view, 'Tab', 9)).toBe(true);
  expect(view.state.sliceDoc()).toBe('  above\n    below');
  expect(view.state.selection.main.head).toBe(12 + offset);
  expect(press(view, 'Tab', 9)).toBe(true);
  expect(view.state.sliceDoc()).toBe('  above\n    below');
  expect(undo(view)).toBe(true);
  expect(view.state.sliceDoc()).toBe(text);
});

it('nests an ordered item at the parent content column and renumbers siblings', () => {
  const text = '10. Parent\n11. Child\n12. Next';
  const view = open(text, text.indexOf('Child') + 2);
  expect(press(view, 'Tab', 9)).toBe(true);
  expect(view.state.sliceDoc()).toBe('10. Parent\n    1. Child\n11. Next');
  expect(view.state.sliceDoc(view.state.selection.main.head - 2, view.state.selection.main.head)).toBe('Ch');
  expect(undo(view)).toBe(true);
  expect(view.state.sliceDoc()).toBe(text);
});

it('preserves relative indentation in a line selection and leaves the next line alone', () => {
  const text = 'above\nfirst\n  second\nleave';
  const view = open(text, text.indexOf('leave'), text.indexOf('first'));
  expect(press(view, 'Tab', 9)).toBe(true);
  expect(view.state.sliceDoc()).toBe('above\n  first\n    second\nleave');
});

it('indents in Vim Insert mode and still lets Escape then Tab move focus', () => {
  const view = open('- Above\n- Below', 14, 14, true);
  press(view, 'i', 73);
  expect(press(view, 'Tab', 9)).toBe(true);
  expect(view.state.sliceDoc()).toBe('- Above\n  - Below');
  press(view, 'Escape', 27);
  expect(press(view, 'Tab', 9)).toBe(false);
});
