// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { EditorView, runScopeHandlers } from '@codemirror/view';
import { undo } from '@codemirror/commands';
import { foldedRanges } from '@codemirror/language';
import { newEditorState } from './editor';

let view: EditorView | undefined;
afterEach(() => { view?.destroy(); view = undefined; });
function editor(text: string, head = 0, live = false, vim = false) {
  return view = new EditorView({ state: newEditorState(text, { anchor: head, head }, live, vim, { onUpdate() {}, follow() {} }) });
}
function press(view: EditorView, key: string, shiftKey = false) {
  return runScopeHandlers(view, new KeyboardEvent('keydown', { key, shiftKey }), 'editor');
}

it('continues a task unchecked and exits a top-level empty item', () => {
  const view = editor('- [x] Done', 10);
  expect(press(view, 'Enter')).toBe(true);
  expect(view.state.sliceDoc()).toBe('- [x] Done\n- [ ] ');
  expect(press(view, 'Enter')).toBe(true);
  expect(view.state.sliceDoc()).toBe('- [x] Done\n');
});

it('continues a list on Enter in Vim insert mode', () => {
  const view = editor('- One', 4, true, true);
  for (const key of ['a', 'Enter']) {
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  }
  expect(view.state.sliceDoc()).toBe('- One\n- ');
});

it('renumbers siblings across child lists in one undoable edit', () => {
  const original = '4. First\n   - child\n8. Next\n   2. nested\n   3. nested too\n9. Last';
  const view = editor(original, '4. First'.length);
  expect(press(view, 'Enter')).toBe(true);
  expect(view.state.sliceDoc()).toBe('4. First\n5. \n   - child\n6. Next\n   2. nested\n   3. nested too\n7. Last');
  expect(view.state.doc.lineAt(view.state.selection.main.head).text).toBe('5. ');
  expect(undo(view)).toBe(true);
  expect(view.state.sliceDoc()).toBe(original);
});

it('handles digit-width changes without detaching child items', () => {
  const original = '8. First\n9. Next\n   - child\n10. Last';
  const view = editor(original, 8);
  expect(press(view, 'Enter')).toBe(true);
  expect(view.state.sliceDoc()).toBe('8. First\n9. \n10. Next\n    - child\n11. Last');
});

it('renumbers after deleting a sibling without touching its parent or neighboring lists', () => {
  const text = '1. Parent\n   1. First\n   2. Remove me\n   3. Third\n2. Next\n\nBreak\n\n7. Separate\n9. Unchanged';
  const view = editor(text);
  view.dispatch({ changes: { from: view.state.doc.line(3).from, to: view.state.doc.line(4).from }, userEvent: 'delete' });
  expect(view.state.sliceDoc()).toBe('1. Parent\n   1. First\n   2. Third\n2. Next\n\nBreak\n\n7. Separate\n9. Unchanged');
});

it('does not continue a list lookalike in fenced code', () => {
  const view = editor('```\n1. Code\n```', 11);
  press(view, 'Enter');
  expect(view.state.sliceDoc()).toBe('```\n1. Code\n\n```');
});

it.each(['-', '+', '*', '1.', '1)'])('waits for the space after %s before indenting in Live Preview', marker => {
  const view = editor('', 0, true);
  view.dispatch(view.state.replaceSelection(marker), { userEvent: 'input.type' });
  expect(view.contentDOM.querySelector('.wb-list-line')).toBeNull();
  expect(view.contentDOM.textContent).toBe(marker);
  view.dispatch(view.state.replaceSelection(' '), { userEvent: 'input.type' });
  expect(view.contentDOM.querySelector('.wb-list-line')).not.toBeNull();
  expect(!!view.contentDOM.querySelector('.wb-list-bullet')).toBe(marker.length === 1);
  expect(view.state.sliceDoc()).toBe(`${marker} `);
  view.dispatch({ changes: { from: marker.length, to: marker.length + 1 }, userEvent: 'delete.backward' });
  expect(view.contentDOM.querySelector('.wb-list-line')).toBeNull();
  expect(view.contentDOM.textContent).toBe(marker);
});

it('renders nested bullets and folds without changing the source', () => {
  const text = '# Title\n\n- Parent\n  - Child\n  - Other child\n- Next\n\n1. Ordered';
  const view = editor(text, 0, true);
  expect(view.dom.querySelectorAll('.wb-list-bullet')).toHaveLength(4);
  expect(view.dom.querySelectorAll('.wb-list-line')).toHaveLength(5);
  const lines = [...view.dom.querySelectorAll<HTMLElement>('.wb-list-line')];
  expect(lines.map(line => line.style.getPropertyValue('--wb-list-depth').trim())).toEqual(['0', '1', '1', '0', '0']);
  const fold = view.dom.querySelector<HTMLButtonElement>('.wb-list-fold-bullet')!;
  fold.querySelector<HTMLElement>('.wb-list-bullet')!.click();
  expect(foldedRanges(view.state).size).toBe(1);
  expect(fold.getAttribute('aria-expanded')).toBe('false');
  expect(view.dom.textContent).not.toContain('Other child');
  expect(view.dom.querySelector('.wb-list-fold-bullet')).toBe(fold);
  fold.querySelector<HTMLElement>('.wb-list-bullet')!.click();
  expect(foldedRanges(view.state).size).toBe(0);
  expect(view.state.sliceDoc()).toBe(text);
});
