// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { undo, redo } from '@codemirror/commands';
import { EditorSelection, EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { foldEffect } from '@codemirror/language';
import { getCM, Vim } from '@replit/codemirror-vim';
import { clearMocks, mockIPC } from '@tauri-apps/api/mocks';
import { lineNumberMode, markdownLanguage, newEditorState, numberedGutter, previewMode, sourceDisplay } from './editor';
import { livePreview } from './preview';
import { caretParked } from './note-caret';

it.each(['desktop', 'browser'])('copies Vim yanks in %s without changing Vim registers or copying deletes', (platform) => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  const previous = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: platform === 'browser' ? writeText : undefined } });
  if (platform === 'desktop') {
    vi.stubGlobal('isTauri', true);
    mockIPC((command, args) => {
      expect(command).toBe('plugin:clipboard-manager|write_text');
      return writeText((args as { text: string }).text);
    });
  }
  const view = new EditorView({ state: newEditorState('**first**\nsecond', { anchor: 0, head: 0 }, true, true, { onUpdate() {}, follow() {} }) });
  try {
    const cm = getCM(view)!;
    const keys = (...keys: string[]) => keys.forEach(key => Vim.handleKey(cm, key, 'user'));
    keys('y', 'y');
    expect(writeText).toHaveBeenLastCalledWith('**first**\n');
    expect(Vim.getRegisterController().getRegister('0').toString()).toBe('**first**\n');
    view.dispatch({ selection: EditorSelection.cursor(view.state.doc.line(2).from) });
    keys('v', 'l', 'y');
    expect(writeText).toHaveBeenLastCalledWith('se');
    Vim.handleEx(cm as Parameters<typeof Vim.handleEx>[0], 'yank');
    expect(writeText).toHaveBeenLastCalledWith('second\n');
    expect(view.state.sliceDoc()).toBe('**first**\nsecond');
    keys('"', 'a', 'y', 'y');
    expect(Vim.getRegisterController().getRegister('a').toString()).toBe('second\n');
    keys('"', '_', 'y', 'y');
    keys('d', 'w');
    expect(writeText).toHaveBeenCalledTimes(3);
  } finally {
    view.destroy();
    if (platform === 'desktop') {
      clearMocks();
      vi.unstubAllGlobals();
    }
    if (previous) Object.defineProperty(navigator, 'clipboard', previous);
    else Reflect.deleteProperty(navigator, 'clipboard');
  }
});

it.each([
  ['![[Assets/Diagram.png|320]]', 'Diagram', 'Assets/Diagram.png', undefined, false],
  ['![[Report.pdf#page=3&height=400|Report]]', 'page=3', 'Report.pdf', 'page=3&height=400', false],
  ['![Chart](/Chart%20%231.png)', 'Chart', '/Chart #1.png', undefined, true],
  ['![Page][report]\n\n[report]: <Assets/Final Report.pdf#page=2>', 'Page', 'Assets/Final Report.pdf', 'page=2', true],
  ['[Report](Assets/Report.pdf#page=3)', 'Report', 'Assets/Report.pdf', 'page=3', true],
  ['[[Report.pdf#page=3|Report]]', '#page', 'Report.pdf', 'page=3', false],
] as const)('opens %s in a new tab with Mod+Enter in either mode, including Vim', (source, marker, target, fragment, relative) => {
  for (const live of [false, true]) for (const vim of [false, true]) {
    const follow = vi.fn();
    const at = source.indexOf(marker) + 1;
    const view = new EditorView({ state: newEditorState(source, { anchor: at, head: at }, live, vim, { onUpdate() {}, follow }) });
    try {
      const event = new KeyboardEvent('keydown', { key: 'Enter', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true });
      view.contentDOM.dispatchEvent(event);
      expect(follow).toHaveBeenCalledExactlyOnceWith(target, fragment, relative, true);
      expect(event.defaultPrevented).toBe(true);
      expect(view.state.sliceDoc()).toBe(source);
    } finally { view.destroy(); }
  }
});

it('edits several ranges in one undo step and preserves them across preview changes', () => {
  const text = 'first old\r\nsecond old';
  const view = new EditorView({ state: newEditorState(text, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
  try {
    const [first, second] = [1, 2].map(n => view.state.doc.line(n));
    const selection = EditorSelection.create([EditorSelection.range(first.to - 3, first.to), EditorSelection.range(second.to - 3, second.to)], 1);
    view.dispatch({ selection });
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    expect(view.state.selection.eq(selection)).toBe(true);
    view.dispatch(view.state.replaceSelection('new'), { userEvent: 'input.type' });
    expect(view.state.sliceDoc()).toBe('first new\r\nsecond new');
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(text);
    expect(view.state.selection.eq(selection)).toBe(true);
    expect(redo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe('first new\r\nsecond new');
  } finally { view.destroy(); }
});

it('moves only cursors inside a newly collapsed section', () => {
  const text = '# Section\n\nBody\n\n# Next\n\nOutside';
  const view = new EditorView({ state: newEditorState(text, { anchor: text.length, head: text.length }, true, false, { onUpdate() {}, follow() {} }) });
  try {
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(text.indexOf('Body') + 1), EditorSelection.cursor(text.length)], 1) });
    view.dom.querySelector<HTMLButtonElement>('[aria-label="Collapse heading"]')!.click();
    expect(view.state.selection.ranges.map(range => range.head)).toEqual([text.indexOf('\n'), text.length]);
    expect(view.state.selection.main.head).toBe(text.length);
  } finally { view.destroy(); }
});

it('keeps multi-cursors out of hidden frontmatter and disables them in read-only embeds', () => {
  const text = '---\ntitle: Note\n---\n\nBody';
  const state = newEditorState(text, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} });
  const next = state.update({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(text.length)], 1) }).state;
  expect(next.selection.ranges.map(range => range.head)).toEqual([text.indexOf('\nBody'), text.length]);
  expect(newEditorState(text, { anchor: 0, head: 0 }, true, false, { readOnly: true, onUpdate() {}, follow() {} }).facet(EditorState.allowMultipleSelections)).toBe(false);
});

it('clears additional cursors on Escape without swallowing Vim Escape', () => {
  for (const modal of [false, true]) {
    const view = new EditorView({ state: newEditorState('first\nsecond', { anchor: 0, head: 0 }, true, modal, { onUpdate() {}, follow() {} }) });
    try {
      const cm = getCM(view);
      if (cm) Vim.handleKey(cm, 'i', 'user');
      view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(2), EditorSelection.cursor(8)], 1) });
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      expect(view.state.selection.ranges).toHaveLength(1);
      expect(view.state.selection.main.empty).toBe(true);
      if (modal) expect(cm!.state.vim!.insertMode).toBeFalsy();
      expect(view.state.sliceDoc()).toBe('first\nsecond');
    } finally { view.destroy(); }
  }
});

it('exits Vim Insert, parks the Normal-mode caret, then leaves on consecutive Escapes', async () => {
  const onParkedEscape = vi.fn(() => true);
  const parent = document.body.appendChild(document.createElement('div'));
  const start = { anchor: 2, head: 2 };
  const view = new EditorView({ parent, state: newEditorState('Note', start, true, true, {
    onUpdate() {}, follow() {}, onParkedEscape,
  }) });
  const press = (key: string, repeat = false) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, repeat, bubbles: true, cancelable: true }));
  try {
    view.focus();
    press('i');
    expect(getCM(view)!.state.vim!.insertMode).toBe(true);
    view.dispatch({ ...view.state.replaceSelection('!'), userEvent: 'input.type' });
    press('Escape');
    expect(getCM(view)!.state.vim!.insertMode).toBeFalsy();
    await Promise.resolve();
    expect(caretParked(view.state)).toBe(false);
    expect(onParkedEscape).not.toHaveBeenCalled();

    press('Escape', true);
    expect(caretParked(view.state)).toBe(false);
    const bookmark = view.state.selection.main.head;
    press('Escape');
    expect(caretParked(view.state)).toBe(true);
    expect(view.state.selection.main.head).toBe(bookmark);
    expect(onParkedEscape).not.toHaveBeenCalled();

    press('Escape');
    expect(onParkedEscape).toHaveBeenCalledExactlyOnceWith(view);
    expect(view.state.sliceDoc()).toBe('No!te');
  } finally { view.destroy(); parent.remove(); }
});

it.each(['Enter', 'Tab'])('parks a live preview selection and restores it with %s without editing', key => {
  const text = 'Opening\n\n**bold** and more';
  const anchor = text.indexOf('bold');
  const view = new EditorView({ state: newEditorState(text, { anchor, head: anchor }, true, false, { onUpdate() {}, follow() {} }) });
  const press = (key: string) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  try {
    expect(view.contentDOM.textContent).toContain('**bold**');
    expect(press('Escape')).toBe(false);
    expect(caretParked(view.state)).toBe(true);
    expect(view.contentDOM.textContent).not.toContain('**bold**');
    expect(press(key)).toBe(false);
    expect(caretParked(view.state)).toBe(false);
    expect(view.contentDOM.textContent).toContain('**bold**');
    expect(view.state.selection.main.head).toBe(anchor);
    expect(view.state.sliceDoc()).toBe(text);
  } finally { view.destroy(); }
});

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

it('highlights Markdown syntax only in Source without hiding punctuation', () => {
  const text = '# Heading\n\n**bold** and *italic* and ~~removed~~\n\n[Link](https://example.com) [[Wiki]] `code`\n\n> Quote\n\n- [ ] Task';
  const view = new EditorView({ state: newEditorState(text, { anchor: 0, head: 0 }, false, false, { onUpdate() {}, follow() {} }) });
  const highlighted = (kind: string) => [...view.contentDOM.querySelectorAll(`.wb-syntax-${kind}`)].map(el => el.textContent).join('');
  try {
    for (const [kind, value] of Object.entries({ heading: 'Heading', 'heading-mark': '#', strong: 'bold', emphasis: 'italic', strike: 'removed', link: 'Link', url: 'https://example.com', code: 'code', quote: 'Quote', marker: '-', literal: '[ ]' })) {
      expect(highlighted(kind), kind).toContain(value);
    }
    expect(highlighted('link')).toContain('[[Wiki]]');
    expect(view.contentDOM.textContent).toContain('**bold**');
    view.dispatch({ effects: previewMode.reconfigure(livePreview) });
    expect(view.contentDOM.querySelector('[class*="wb-syntax-"]')).toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
  } finally { view.destroy(); }
});

it('keeps fenced language highlighting separate from Markdown highlighting', async () => {
  const text = '# Heading\n\n```js\nconst flag = true;\n```';
  markdownLanguage.language.parser.parse(text); // Request the lazy fenced language.
  await import('@codemirror/lang-javascript');
  await Promise.resolve(); // Let the language description cache the loaded support.
  const view = new EditorView({ state: newEditorState(text, { anchor: 0, head: 0 }, false, false, { onUpdate() {}, follow() {} }) });
  try {
    const keyword = [...view.contentDOM.querySelectorAll('span')].find(el => el.textContent === 'const');
    expect(keyword?.className).toBeTruthy();
    expect(keyword?.className).not.toContain('wb-syntax-');
  } finally { view.destroy(); }
});

it('places a Vim Normal mode click on the last grapheme, not the newline', () => {
  const text = 'abc👩‍💻\n\nLast';
  const view = new EditorView({ state: newEditorState(text, { anchor: 0, head: 0 }, true, true, { onUpdate() {}, follow() {} }) });
  const clickAt = (line: number) => view.dispatch({ selection: { anchor: view.state.doc.line(line).to }, userEvent: 'select.pointer' });
  try {
    clickAt(1);
    expect(view.state.selection.main.head).toBe(3);
    clickAt(2);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
    clickAt(3);
    expect(view.state.selection.main.head).toBe(text.length - 1);
    Vim.handleKey(getCM(view)!, 'i', 'user');
    clickAt(1);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(1).to);
  } finally { view.destroy(); }
});

it('preserves pointer selection endpoints when dragging or editing without Vim', () => {
  for (const modal of [true, false]) {
    const view = new EditorView({ state: newEditorState('abc\nnext', { anchor: 0, head: 0 }, false, modal, { onUpdate() {}, follow() {} }) });
    try {
      view.dispatch({ selection: { anchor: modal ? 1 : 3, head: 3 }, userEvent: 'select.pointer' });
      expect(view.state.selection.main.head).toBe(3);
    } finally { view.destroy(); }
  }
});
