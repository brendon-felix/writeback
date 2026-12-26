// @vitest-environment jsdom
import { CompletionContext, completionStatus, currentCompletions, startCompletion } from '@codemirror/autocomplete';
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { caretCompletionSource, caretNoteChoices, caretTagChoices, caretTrigger } from './caret-completions';
import { caretParked } from './note-caret';
import { newEditorState } from './editor';
import type { NoteSummary } from './native';
import { wikiResolver } from './wiki-links';

const hooks = { onUpdate() {}, follow() {} };
const rects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
beforeAll(() => { if (!rects) Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true }); });
afterAll(() => { if (!rects) Reflect.deleteProperty(Range.prototype, 'getClientRects'); });

function stateAt(source: string, live = false) {
  const pos = source.indexOf('¦');
  return newEditorState(source.replace('¦', ''), { anchor: pos, head: pos }, live, false, hooks);
}

it.each([false, true])('recognizes the same link, embed, and tag ranges in live=%s', live => {
  for (const [source, kind, query, replaced] of [
    ['[[¦', 'link', '', '[['],
    ['Start [[Ar¦]] end', 'link', 'Ar', '[[Ar]]'],
    ['![[¦]', 'embed', '', '![[]'],
    ['![[Some File¦]]]', 'embed', 'Some File', '![[Some File]]'],
    ['#¦', 'tag', '', '#'],
    ['(#work/¦project)', 'tag', 'work/', '#work/project'],
    ['\\\\[[X¦', 'link', 'X', '[[X'],
  ]) {
    const state = stateAt(source, live);
    const trigger = caretTrigger(state, state.selection.main.head);
    expect(trigger, source).toMatchObject({ kind, query });
    expect(state.sliceDoc(trigger!.from, trigger!.to)).toBe(replaced);
  }
});

it('does not complete literal text, wiki subtargets, incomplete selections, and existing link bodies', () => {
  for (const source of [
    '`[[File¦`', '```txt\n![[Fi¦\n```', '%% #wor¦ %%', '---\ntitle: "[[File¦"\n---\n',
    '\\[[Fi¦', '\\![[Fi¦', '\\#wor¦', '[[Example#hea¦', '[[File|#tag¦]]', '[[Fi¦le]]',
    '[[Fi¦|Label]]', '[[Fi¦#Heading]]', 'https://example.test/#wo¦', '##¦', 'first#wo¦', '#/¦', '#work//¦',
  ]) {
    const state = stateAt(source);
    expect(caretTrigger(state, state.selection.main.head), source).toBeUndefined();
  }
  let state = stateAt('[[Fi¦');
  state = state.update({ selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(4)]) }).state;
  expect(caretTrigger(state, state.selection.main.head)).toBeUndefined();
  state = state.update({ selection: EditorSelection.range(1, 4) }).state;
  expect(caretTrigger(state, state.selection.main.head)).toBeUndefined();
  const embedded = newEditorState('[[', { anchor: 2, head: 2 }, true, false, { ...hooks, readOnly: true });
  expect(caretTrigger(embedded, 2)).toBeUndefined();
});

it('ranks recent notes, retains aliases, and includes attachments only for embeds', () => {
  const note = (id: string, title: string, path: string, attachment?: boolean): NoteSummary => ({ id, title, path, group: 'Workspace', modifiedMs: 0, attachment });
  const source = note('home', 'Home', 'Local/Home.md');
  const local = note('local', 'Guide', 'Local/Guide.md');
  const other = note('other', 'Guide', 'Away/Guide.md');
  const image = note('image', 'Guide Image.png', 'Assets/Guide Image.png', true);
  const unusual = note('hash', 'Guide #1.png', 'Assets/Guide #1.png', true);
  const catalog = {
    notes: [source, local, other, image, unusual], recent: [image.id, other.id], aliases: new Map([[other.id, ['Primer']]]),
    source: source.id, vaultPath: (note: NoteSummary) => note.path, resolve: wikiResolver([source, local, other], true), fallback: () => '',
  };
  expect(caretNoteChoices('link', '', catalog).map(({ label, detail, text }) => [label, detail, text])).toEqual([
    ['Guide', 'Away/Guide.md', '[[Away/Guide]]'],
    ['Primer', '↪ Away/Guide.md', '[[Away/Guide|Primer]]'],
    ['Guide', 'Local/Guide.md', '[[Guide]]'],
  ]);
  expect(caretNoteChoices('link', 'Primer', catalog).map(row => row.text)).toEqual(['[[Away/Guide|Primer]]']);
  expect(caretNoteChoices('embed', '', catalog).map(row => row.text)).toEqual([
    '![[/Assets/Guide Image.png]]', '![[Away/Guide]]', '![[Away/Guide|Primer]]', '![[Guide]]', '![](/Assets/Guide%20%231.png)',
  ]);
  expect(caretTagChoices([
    { name: 'work', count: 1 }, { name: 'work/project', count: 2 }, { name: 'old/work', count: 20 }, { name: 'homework', count: 80 },
    { name: '/work', count: 9 },
  ], 'WoRk').map(row => row.text)).toEqual(['#work', '#work/project', '#old/work', '#homework']);
});

const choices = caretCompletionSource(({ query, kind }) => {
  if (kind === 'tag') return caretTagChoices([{ name: 'work/project', count: 1 }], query);
  return [{ label: 'Alpha', text: '[[Alpha]]', type: 'document' }, { label: 'Beta', text: '[[Beta]]', type: 'document' }];
});

it('anchors the result at the active caret, not the trigger start', async () => {
  const state = stateAt('Start [[A¦]] rest');
  const pos = state.selection.main.head;
  expect(await choices(new CompletionContext(state, pos, false))).toMatchObject({ from: pos, to: pos });
});

function mount(live: boolean, modal: boolean, source = choices) {
  const state = newEditorState('', { anchor: 0, head: 0 }, live, modal, { ...hooks, linkCompletion: source });
  const parent = document.body.appendChild(document.createElement('div'));
  const view = new EditorView({ parent, state });
  view.focus();
  if (modal) Vim.handleKey(getCM(view)!, 'i', 'user');
  return { view, destroy() { view.destroy(); parent.remove(); } };
}

const press = (view: EditorView, key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
};

function type(view: EditorView, text: string) {
  for (const char of text) {
    const { state } = view;
    const { from, to } = state.selection.main;
    const fallback = () => state.update(state.replaceSelection(char), { userEvent: 'input.type' });
    if (!state.facet(EditorView.inputHandler).some(handler => handler(view, from, to, char, fallback))) view.dispatch(fallback());
  }
}

it.each([[false, false], [true, true]])('auto-opens on [[ and accepts via keyboard (live=%s, Vim=%s)', async (live, modal) => {
  const { view, destroy } = mount(live, modal);
  try {
    type(view, '[[');
    expect(view.state.sliceDoc()).toBe('[[]]');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(view.dom.querySelector('.wb-caret-completions [aria-selected]')?.textContent).toContain('Alpha');
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(press(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toBe('[[Beta]]');
    expect(view.state.selection.main.head).toBe(8);
    expect(completionStatus(view.state)).toBeNull();
    if (modal) expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    view.dispatch({ selection: { anchor: 2 } });
    expect(press(view, 'Backspace')).toBe(true);
    expect(view.state.sliceDoc()).toBe('[Beta]');
  } finally { destroy(); }
});

it('updates after backspace and completes tags by mouse without moving focus', async () => {
  const { view, destroy } = mount(true, false);
  try {
    type(view, '#');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    type(view, 'wo');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Backspace')).toBe(true);
    expect(view.state.sliceDoc()).toBe('#w');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    view.dom.querySelector('.wb-caret-completions li')?.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    expect(view.state.sliceDoc()).toBe('#work/project');
    expect(view.hasFocus).toBe(true);
  } finally { destroy(); }
});

it('starts an embed popup after the paired opener and accepts on Enter', async () => {
  const source = caretCompletionSource(({ kind }) => kind === 'embed' ? [{ label: 'Image.png', text: '![[/Image.png]]', type: 'file' }] : []);
  const { view, destroy } = mount(true, false, source);
  try {
    type(view, '![[');
    expect(view.state.sliceDoc()).toBe('![[]]');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe('![[/Image.png]]');
  } finally { destroy(); }
});

it.each([[false, false], [true, true]])('offers the Obsidian highlight palette after == (live=%s, Vim=%s)', async (live, modal) => {
  const { view, destroy } = mount(live, modal);
  try {
    type(view, '==');
    expect(view.state.sliceDoc()).toBe('====');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(currentCompletions(view.state).map(option => option.label)).toEqual([
      'Default', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple',
    ]);
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe('==🔴==');
    expect(view.state.selection.main.head).toBe(4);
    type(view, 'text==');
    expect(view.state.sliceDoc()).toBe('==🔴text==');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    if (modal) expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    if (live) {
      type(view, ' '); // Move beyond the delimiter so Live Preview hides the syntax.
      expect(view.dom.querySelector('.wb-highlight-red')?.textContent).toBe('text');
    }
  } finally { destroy(); }
});

it('can keep a default highlight without inserting an emoji, by choosing Default or typing through', async () => {
  const { view, destroy } = mount(false, false);
  try {
    type(view, '==');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe('====');
    expect(view.state.selection.main.head).toBe(2);
    expect(completionStatus(view.state)).toBeNull();
    type(view, 'first== ');
    type(view, '==');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    type(view, 'next');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    expect(view.state.sliceDoc()).toBe('==first== ==next==');
  } finally { destroy(); }
});

it('adds and tracks a missing closer when accepting a highlight color next to text', async () => {
  const { view, destroy } = mount(false, false);
  try {
    type(view, 'word');
    type(view, '==');
    expect(view.state.sliceDoc()).toBe('word==');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(press(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toBe('word==🔴==');
    type(view, 'x==');
    expect(view.state.sliceDoc()).toBe('word==🔴x==');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
  } finally { destroy(); }
});

it.each([[false, false], [true, false], [true, true]])('offers highlight colors when equals wraps a selection (live=%s, backward=%s)', async (live, backward) => {
  const { view, destroy } = mount(live, false);
  try {
    type(view, 'alpha beta gamma');
    for (const presses of ['=', '==']) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'alpha beta gamma' }, selection: backward ? { anchor: 10, head: 6 } : { anchor: 6, head: 10 } });
      type(view, presses);
      expect(view.state.sliceDoc()).toBe('alpha ==beta== gamma');
      await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
      expect(press(view, 'ArrowDown')).toBe(true);
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.sliceDoc()).toBe('alpha ==🔴beta== gamma');
      const { from, to } = view.state.selection.main;
      expect(view.state.sliceDoc(from, to)).toBe('beta');
      expect(completionStatus(view.state)).toBeNull();
    }
  } finally { destroy(); }
});

it('keeps a wrapped selection plain with Default, and lets typing replace it', async () => {
  const { view, destroy } = mount(false, false);
  try {
    type(view, 'beta');
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    type(view, '=');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe('==beta==');
    expect(startCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    type(view, 'x');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBeNull());
    expect(view.state.sliceDoc()).toBe('==x==');
  } finally { destroy(); }
});

it('keeps the picker active through a second equals sign, so Enter never replaces the selection', async () => {
  const { view, destroy } = mount(false, false);
  try {
    type(view, 'beta');
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    type(view, '=');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    type(view, '=');
    expect(completionStatus(view.state)).toBe('active');
    expect(press(view, 'ArrowDown')).toBe(true);
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe('==🔴beta==');
  } finally { destroy(); }
});

it('colors an opener typed before existing text without closing it early', async () => {
  const { view, destroy } = mount(false, false);
  try {
    for (const [text, result] of [['word', '==🔴word'], ['word== end', '==🔴word== end']]) {
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: 0 } });
      type(view, '==');
      await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
      expect(press(view, 'ArrowDown')).toBe(true);
      expect(press(view, 'Enter')).toBe(true);
      expect(view.state.sliceDoc()).toBe(result);
      expect(view.state.selection.main.head).toBe(4);
    }
  } finally { destroy(); }
});

it('does not suggest highlight colors at a closer or in literal Markdown', async () => {
  const { view, destroy } = mount(false, false);
  try {
    for (const source of ['==text==¦', '`==¦`', '```js\n==¦\n```', '%% ==¦ %%', '[[Link|==¦]]', '\\==¦', '===¦', '---\ntitle: ==¦\n---\n']) {
      const pos = source.indexOf('¦');
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: source.replace('¦', '') }, selection: { anchor: pos } });
      expect(startCompletion(view), source).toBe(true);
      await vi.waitFor(() => expect(completionStatus(view.state), source).toBeNull());
      expect(currentCompletions(view.state), source).toEqual([]);
    }
  } finally { destroy(); }
});

it('lets Escape exit Vim Insert mode immediately after typing plain text', () => {
  const { view, destroy } = mount(false, true);
  try {
    type(view, 'w');
    press(view, 'Escape');
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
  } finally { destroy(); }
});

it('cancels a pending popup and exits Vim Insert on the same Escape', async () => {
  let finish: (() => void) | undefined;
  const source = caretCompletionSource(() => new Promise(resolve => {
    finish = () => resolve([{ label: 'Alpha', text: '[[Alpha]]', type: 'document' }]);
  }));
  const { view, destroy } = mount(false, true, source);
  try {
    view.dispatch({ changes: { from: 0, insert: '[[' }, selection: { anchor: 2 }, userEvent: 'input.type' });
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    expect(press(view, 'Escape')).toBe(true);
    finish!();
    await Promise.resolve();
    expect(completionStatus(view.state)).toBeNull();
    expect(currentCompletions(view.state)).toEqual([]);
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
    expect(caretParked(view.state)).toBe(false);
    press(view, 'Escape');
    expect(caretParked(view.state)).toBe(true);
  } finally { destroy(); }
});

it.each([['[[', '[[Alpha]]'], ['#', '#work/project']])('one Escape exits Vim Insert without parking after accepting %s with Enter', async (opener, completed) => {
  const { view, destroy } = mount(true, true);
  try {
    type(view, opener);
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Enter')).toBe(true);
    expect(view.state.sliceDoc()).toBe(completed);
    expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    press(view, 'Escape');
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
    expect(caretParked(view.state)).toBe(false);
    press(view, 'Escape');
    expect(caretParked(view.state)).toBe(true);
  } finally { destroy(); }
});

it.each([['[', '[]'], ['(', '()'], ['`'.repeat(3), '```\n```']])('one Escape exits Vim Insert without parking after pairing %s', (opener, paired) => {
  const { view, destroy } = mount(true, true);
  try {
    type(view, opener);
    expect(view.state.sliceDoc()).toBe(paired);
    expect(getCM(view)?.state.vim?.insertMode).toBe(true);
    press(view, 'Escape');
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
    expect(caretParked(view.state)).toBe(false);
    press(view, 'Escape');
    expect(caretParked(view.state)).toBe(true);
  } finally { destroy(); }
});

it.each(['[[', '#'])('one Escape dismisses the active %s popup and exits Vim Insert without parking', async opener => {
  const { view, destroy } = mount(true, true);
  try {
    type(view, opener);
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    const source = view.state.sliceDoc();
    expect(press(view, 'Escape')).toBe(true);
    expect(completionStatus(view.state)).toBeNull();
    expect(view.state.sliceDoc()).toBe(source);
    expect(getCM(view)?.state.vim?.insertMode).toBe(false);
    expect(caretParked(view.state)).toBe(false);
    press(view, 'Escape');
    expect(caretParked(view.state)).toBe(true);
  } finally { destroy(); }
});

it('only dismisses the first popup Escape when Vim is off', async () => {
  const { view, destroy } = mount(true, false);
  try {
    type(view, '[[');
    await vi.waitFor(() => expect(completionStatus(view.state)).toBe('active'));
    expect(press(view, 'Escape')).toBe(true);
    expect(completionStatus(view.state)).toBeNull();
    expect(caretParked(view.state)).toBe(false);
    press(view, 'Escape');
    expect(caretParked(view.state)).toBe(true);
  } finally { destroy(); }
});
