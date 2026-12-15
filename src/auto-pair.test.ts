// @vitest-environment jsdom
import { EditorSelection, Transaction } from '@codemirror/state';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { expect, it } from 'vitest';
import { newEditorState } from './editor';

const hooks = { onUpdate() {}, follow() {} };
function editor(text = '', anchor = text.length, head = anchor, live = false, modal = false) {
  return new EditorView({ state: newEditorState(text, { anchor, head }, live, modal, hooks) });
}
function key(view: EditorView, key: string) {
  return view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
function input(view: EditorView, text: string) {
  const { state } = view;
  const { from, to } = state.selection.main;
  const fallback = () => state.update(state.replaceSelection(text), { userEvent: 'input.type' });
  if (!state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, text, fallback))) view.dispatch(fallback());
}
function type(view: EditorView, text: string) { for (const ch of text) input(view, ch); }
function at(view: EditorView) { return view.state.selection.main.head; }
function snapshot(view: EditorView) { return [view.state.sliceDoc(), at(view)]; }

it.each([false, true])('pairs and steps past two wikilink closers (live: %s)', live => {
  const view = editor('', 0, 0, live);
  try {
    type(view, '[');
    expect(snapshot(view)).toEqual(['[]', 1]);
    type(view, '[');
    expect(snapshot(view)).toEqual(['[[]]', 2]);
    type(view, 'Note]');
    expect(snapshot(view)).toEqual(['[[Note]]', 7]);
    type(view, ']![[Image.png]]');
    expect(snapshot(view)).toEqual(['[[Note]]![[Image.png]]', 22]);
  } finally { view.destroy(); }
});

it.each([
  ['(', ')'], ['{', '}'], ['<', '>'], ['\'', '\''], ['"', '"'], ['*', '*'], ['_', '_'], ['$', '$'], ['$$', '$$'], ['%', '%'], ['%%', '%%'], ['~~', '~~'], ['==', '=='],
])('pairs %s with %s and steps across the generated closer', (open, close) => {
  const view = editor();
  try {
    type(view, open);
    expect(snapshot(view)).toEqual([open + close, open.length]);
    type(view, 'word' + close);
    expect(snapshot(view)).toEqual([open + 'word' + close, open.length + 4 + close.length]);
  } finally { view.destroy(); }
});

it('matches Obsidian’s inline-to-fenced backtick sequence and accepts a language before Enter', () => {
  const view = editor('  ');
  try {
    type(view, '`');
    expect(snapshot(view)).toEqual(['  ``', 3]);
    type(view, '`');
    expect(snapshot(view)).toEqual(['  ``', 4]);
    type(view, '`');
    expect(snapshot(view)).toEqual(['  ```\n  ```', 5]);
    type(view, 'js');
    expect(runScopeHandlers(view, new KeyboardEvent('keydown', { key: 'Enter' }), 'editor')).toBe(true);
    type(view, 'code');
    expect(view.state.sliceDoc()).toBe('  ```js\n  code\n  ```');
    view.dispatch({ selection: { anchor: view.state.doc.line(3).to - 3 } });
    type(view, '```');
    expect(snapshot(view)).toEqual(['  ```js\n  code\n  ```', view.state.doc.length]);
  } finally { view.destroy(); }
});

it('keeps fenced insertions as real lines in a CRLF note', () => {
  const view = editor('line\r\n', 5);
  try {
    type(view, '```');
    expect(view.state.doc.lines).toBe(3);
    expect(snapshot(view)).toEqual(['line\r\n```\r\n```', 8]);
  } finally { view.destroy(); }
});

it.each([['[[', '[[text]]', 2, 6], ['(', '(text)', 1, 5], ['**', '**text**', 2, 6], ['~', '~~text~~', 2, 6], ['```', '```\ntext\n```', 4, 8]] as const)(
  'wraps a reverse selection with %s and preserves its direction', (typed, expected, from, to) => {
    const view = editor('text', 4, 0);
    try {
      type(view, typed);
      expect(view.state.sliceDoc()).toBe(expected);
      expect([view.state.selection.main.anchor, at(view)]).toEqual([to, from]);
    } finally { view.destroy(); }
  },
);

it('does not pair word-internal punctuation, skip preexisting closers, or expand pasted text', () => {
  const view = editor('dont )', 3);
  try {
    input(view, "'");
    expect(view.state.sliceDoc()).toBe("don't )");
    view.dispatch({ selection: { anchor: view.state.doc.length - 1 } });
    input(view, ')');
    expect(view.state.sliceDoc()).toBe("don't ))");
    view.dispatch({ changes: { from: 0, insert: '[[' }, annotations: Transaction.userEvent.of('input.paste') });
    expect(view.state.sliceDoc()).toBe("[[don't ))");
  } finally { view.destroy(); }
});

it('deletes empty generated pairs and applies mixed multi-caret typing in one undo step', () => {
  const view = editor('abc\n', 1);
  try {
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)], 1) });
    input(view, '[');
    expect(view.state.sliceDoc()).toBe('a[bc\n[]');
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe('abc\n');
    view.dispatch({ selection: { anchor: 4 } });
    type(view, '[[ ');
    // Delete the space normally, then delete just the inner pair.
    key(view, 'Backspace');
    key(view, 'Backspace');
    expect(snapshot(view)).toEqual(['abc\n[]', 5]);
  } finally { view.destroy(); }
});

it.each([['(', ')'], ['[[', ']]'], ['$$', '$$'], ['~~', '~~']] as const)(
  'deletes the linked %s opener and its closer without deleting the contents', (open, close) => {
    const view = editor();
    try {
      type(view, open + 'kept');
      view.dispatch({ selection: { anchor: open.length } });
      key(view, 'Backspace');
      const remaining = open === '[[' ? '[kept]' : 'kept';
      expect(view.state.sliceDoc()).toBe(remaining);
      expect(undo(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe(open + 'kept' + close);
    } finally { view.destroy(); }
  },
);

it.each([false, true])('removes a generated fence as a pair, preserving its body and surrounding lines (live: %s)', live => {
  const view = editor('before\nafter', 7, 7, live);
  try {
    // Start on a blank line to avoid changing the text on either side.
    view.dispatch({ changes: { from: 7, insert: '\n' }, selection: { anchor: 7 } });
    type(view, '```');
    expect(snapshot(view)).toEqual(['before\n```\n```\nafter', 10]);
    view.dispatch({ changes: { from: 10, insert: '\ncode' }, selection: { anchor: 10 } });
    key(view, 'Backspace');
    expect(view.state.sliceDoc()).toBe('before\ncode\nafter');
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe('before\n```\ncode\n```\nafter');
  } finally { view.destroy(); }
});

it('removes empty fences and finds existing closing fences without typing history', () => {
  const fresh = editor();
  const loaded = editor('```js\nx\n```\nnext', 0);
  try {
    type(fresh, '```');
    key(fresh, 'Backspace');
    expect(snapshot(fresh)).toEqual(['', 0]);
    key(loaded, 'Delete');
    expect(snapshot(loaded)).toEqual(['js\nx\nnext', 0]);
  } finally { fresh.destroy(); loaded.destroy(); }
});

it('lets Vim own Normal mode and pairs typed input in Vim Insert mode', () => {
  const view = editor('', 0, 0, true, true);
  try {
    expect(key(view, '[')).toBe(false);
    expect(snapshot(view)).toEqual(['', 0]);
    key(view, 'Escape');
    key(view, 'i');
    type(view, '(yes)');
    expect(snapshot(view)).toEqual(['(yes)', 5]);
    type(view, '{');
    key(view, 'Backspace');
    expect(snapshot(view)).toEqual(['(yes)', 5]);
  } finally { view.destroy(); }
});

it('does not register the pairing input handler in embedded read-only editors', () => {
  const view = new EditorView({ state: newEditorState('', { anchor: 0, head: 0 }, true, false, { ...hooks, readOnly: true }) });
  try {
    expect(view.state.facet(EditorView.inputHandler).some(handler => handler(view, 0, 0, '[', () => view.state.update({})))).toBe(false);
    expect(snapshot(view)).toEqual(['', 0]);
  } finally { view.destroy(); }
});
