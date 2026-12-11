// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { EditorView } from '@codemirror/view';
import { foldEffect } from '@codemirror/language';
import { lineNumberMode, newEditorState, numberedGutter, previewMode, sourceDisplay } from './editor';
import { livePreview } from './preview';

it('keeps the line number gutter off by default and toggles it without editing the note', () => {
  const text = '# Title\n\n- Parent\n  - Child\n- Next';
  const selection = { anchor: 2, head: 4 };
  const view = new EditorView({ state: newEditorState(text, selection, true, true, { onUpdate() {}, follow() {} }) });
  const labels = () => [...view.dom.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement')]
    .filter(el => el.hasAttribute('style') && !el.style.visibility).map(el => el.textContent);
  try {
    expect(view.dom.querySelector('.cm-lineNumbers')).toBeNull();
    view.dispatch({ effects: lineNumberMode.reconfigure(numberedGutter) });
    expect(labels()).toEqual(['1', '2', '3', '4', '5']);
    view.dispatch({ effects: foldEffect.of({ from: view.state.doc.line(3).to, to: view.state.doc.line(4).to }) });
    expect(labels()).toEqual(['1', '2', '3', '5']);
    expect(view.dom.classList.contains('wb-source')).toBe(false);
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    expect(view.dom.classList.contains('wb-source')).toBe(true);
    expect(labels()).toEqual(['1', '2', '3', '5']);
    view.dispatch({ effects: previewMode.reconfigure(livePreview) });
    expect(view.dom.classList.contains('wb-source')).toBe(false);
    view.dispatch({ effects: lineNumberMode.reconfigure([]) });
    expect(view.dom.querySelector('.cm-lineNumbers')).toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
    expect(view.state.selection.main).toMatchObject(selection);
  } finally { view.destroy(); }
});
