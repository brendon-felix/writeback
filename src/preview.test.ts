// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCM, Vim } from '@replit/codemirror-vim';
import { newEditorState, previewMode } from './editor';
import { livePreview, wikiAt } from './preview';

const fixture = '# Heading\n\nKeep **bold**, and [[course|shown alias]] follows.\n\n- [ ] A task\n';
const hooks = { onUpdate() {}, follow: vi.fn() };
let editor: EditorView | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

function setup(text = fixture, anchor = 0, live = true) {
  editor = new EditorView({ state: newEditorState(text, { anchor, head: anchor }, live, false, hooks), parent: document.body });
  return editor;
}

describe('one-document Live Preview', () => {
  it('reveals the touched bold or link independently, without changing the document', () => {
    const view = setup();
    expect(view.contentDOM.textContent).toContain('Keep bold, and shown alias follows.');
    const bold = fixture.indexOf('bold') + 1;
    view.dispatch({ selection: { anchor: bold } });
    expect(view.contentDOM.textContent).toContain('Keep **bold**, and shown alias follows.');
    const alias = fixture.indexOf('shown') + 1;
    view.dispatch({ selection: { anchor: alias } });
    expect(view.contentDOM.textContent).toContain('Keep bold, and [[course|shown alias]] follows.');
    expect(wikiAt(view.state, alias)?.id).toBe('course');
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.contentDOM.textContent).toContain('Keep bold, and shown alias follows.');
    expect(view.state.sliceDoc()).toBe(fixture);
  });

  it('uses the same selection and undo history in Source', () => {
    const view = setup();
    const from = fixture.indexOf('bold');
    const to = fixture.indexOf(']]') + 2;
    view.dispatch({ selection: { anchor: to, head: from } });
    view.dispatch({ effects: previewMode.reconfigure([]) });
    expect(view.contentDOM.textContent).toContain('[[course|shown alias]]');
    expect(view.state.selection.main).toMatchObject({ anchor: to, head: from });
    view.dispatch({ changes: { from, to: from + 4, insert: 'strong' }, userEvent: 'input' });
    view.dispatch({ effects: previewMode.reconfigure(livePreview) });
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(fixture);
  });

  it('toggles a rendered task as a single undoable Markdown edit', () => {
    const view = setup();
    const checkbox = view.contentDOM.querySelector<HTMLButtonElement>('.wb-checkbox');
    expect(checkbox?.getAttribute('aria-checked')).toBe('false');
    checkbox?.click();
    expect(view.state.sliceDoc()).toBe(fixture.replace('[ ]', '[x]'));
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(fixture);
  });

  it('runs normal-mode operations on Markdown, not its projected text', () => {
    const text = 'keep **bold** after\n';
    const start = text.indexOf('bold');
    editor = new EditorView({ state: newEditorState(text, { anchor: start, head: start }, true, true, hooks), parent: document.body });
    const cm = getCM(editor)!;
    expect(cm).not.toBeNull();
    Vim.handleKey(cm, 'd', 'user');
    Vim.handleKey(cm, 'i', 'user');
    Vim.handleKey(cm, 'w', 'user');
    expect(editor.state.sliceDoc()).toBe('keep **** after\n');
    Vim.handleKey(cm, 'u', 'user');
    expect(editor.state.sliceDoc()).toBe(text);
  });

  it('retains CRLF and Unicode on serialization', () => {
    const text = '# Café 👩🏽‍💻\r\n\r\nA note.\r\n';
    const view = setup(text);
    expect(view.state.sliceDoc()).toBe(text);
    view.dispatch({ changes: { from: 2, insert: 'A ' } });
    expect(view.state.sliceDoc()).toBe('# A Café 👩🏽‍💻\r\n\r\nA note.\r\n');
  });
});
