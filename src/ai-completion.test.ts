// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { beforeAll, expect, it, vi } from 'vitest';
import { completionContext, requestAiCompletion, safeAiInsertion, type AiMode } from './ai-completion';
import { caretCompletionSource } from './caret-completions';
import { newEditorState, previewMode, sourceDisplay } from './editor';
import { wikiCatalog, wikiContext } from './wiki-links';

// jsdom does not provide text layout. These tests are about transactions,
// focus, and DOM content, not glyph or caret geometry.
beforeAll(() => {
  Range.prototype.getClientRects ??= () => document.createElement('span').getClientRects();
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

const hooks = { follow() {}, onUpdate() {} };
const initial = 'This note is about';
function mount({ live = true, vim = false, mode = 'manual' as AiMode, request = vi.fn(async () => ' **the next step**.\n- Task'), text = initial, generation = (): number => 0 } = {}) {
  const pos = text.indexOf('¦');
  const cursor = text.slice(0, pos < 0 ? text.length : pos).replace(/\r\n/g, '\n').length;
  const state = newEditorState(text.replace('¦', ''), { anchor: cursor, head: cursor }, live, vim, {
    ...hooks,
    ai: { mode: () => mode, allowed: () => true, generation, request, report: vi.fn() },
    linkCompletion: caretCompletionSource(() => [{ label: 'Alpha', text: '[[Alpha]]', type: 'document' }]),
  });
  const parent = document.body.appendChild(document.createElement('div'));
  const view = new EditorView({ parent, state });
  view.focus();
  return { view, request, ghost: () => view.dom.querySelector('.wb-ai-ghost'), close() { view.destroy(); parent.remove(); } };
}

const key = (view: EditorView, key: string, extra?: KeyboardEventInit) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
};

function type(view: EditorView, value: string, userEvent = 'input.type') {
  view.dispatch(view.state.replaceSelection(value), { userEvent });
}

const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
function deferred() {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>(done => { resolve = done; });
  return { promise, resolve };
}

it.each([false, true])('shows an inert suggestion without changing bytes and commits in one undo step (live=%s)', async live => {
  const { view, ghost, close } = mount({ live, text: `---\r\ntags: [private]\r\n---\r\n${initial}¦\r\n\r\nKeep this` });
  try {
    const before = view.state.sliceDoc();
    // Exercise the same keyboard binding the workspace advertises.
    expect(key(view, 'Enter', { ctrlKey: true, shiftKey: true })).toBe(true);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    expect(ghost()!.textContent).toBe(live ? ' the next step.\n- Task' : ' **the next step**.\n- Task');
    expect(ghost()!.querySelector('strong') !== null).toBe(live);
    expect(view.state.sliceDoc()).toBe(before);
    expect(key(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toBe(before.replace(initial, `${initial} **the next step**.\r\n- Task`));
    expect(ghost()).toBeNull();
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(before);
  } finally { close(); }
});

it('debounces real typing but never sends a paste, deletion or accepted suggestion', async () => {
  const { view, request, ghost, close } = mount({ mode: 'automatic' });
  try {
    type(view, ' what', 'input.paste');
    type(view, ' matters');
    await delay(50);
    type(view, ' most');
    expect(request).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(ghost()).not.toBeNull(), { timeout: 1400 });
    expect(request).toHaveBeenCalledExactlyOnceWith({ prefix: 'This note is about what matters most', suffix: '' });
    key(view, 'Tab');
    await delay(720);
    expect(request).toHaveBeenCalledTimes(1);
  } finally { close(); }
});

it('keeps an automatic request and its suggestion through link catalog refreshes', async () => {
  const answer = deferred();
  const { view, request, ghost, close } = mount({ mode: 'automatic', request: vi.fn(() => answer.promise) });
  const refresh = () => view.dispatch({ effects: wikiCatalog.reconfigure(wikiContext.of({ source: 'note', resolve: () => undefined })) });
  try {
    type(view, ' what matters');
    refresh();
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1), { timeout: 1400 });
    refresh();
    answer.resolve(' most');
    await vi.waitFor(() => expect(ghost()?.textContent).toBe(' most'));
    refresh();
    view.dispatch({ selection: view.state.selection });
    expect(ghost()?.textContent).toBe(' most');
    view.dispatch({ selection: { anchor: 2 } });
    expect(ghost()).toBeNull();
  } finally { close(); }
});

it('keeps the untyped part of a suggestion and accepts only the remainder', async () => {
  const { view, request, ghost, close } = mount({
    mode: 'automatic', text: `${initial}¦\nKeep this`, request: vi.fn(async () => ' 🦀 and more'),
  });
  try {
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(ghost()?.textContent).toBe(' 🦀 and more'));
    type(view, ' ');
    expect(ghost()?.textContent).toBe('🦀 and more');
    type(view, '🦀');
    expect(ghost()?.textContent).toBe(' and more');
    await delay(720);
    expect(request).toHaveBeenCalledTimes(1);
    expect(key(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toBe(`${initial} 🦀 and more\nKeep this`);
    expect(ghost()).toBeNull();
  } finally { close(); }
});

it.each([
  [' full match', 'input.type'],
  [' different', 'input.type'],
  [' full', 'input.paste'],
  [' full', 'input.type.compose'],
  [' full', 'input.type.compose.end'],
])('clears the suggestion after inserting %j via %s', async (insert, userEvent) => {
  const { view, ghost, close } = mount({ request: vi.fn(async () => ' full match') });
  try {
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(ghost()?.textContent).toBe(' full match'));
    type(view, insert, userEvent);
    expect(ghost()).toBeNull();
  } finally { close(); }
});

it.each(['move', 'edit', 'escape', 'composition', 'blur', 'mode', 'destroy'])('ignores a stale reply after %s', async action => {
  const answer = deferred();
  const { view, request, ghost, close } = mount({ request: vi.fn(() => answer.promise) });
  try {
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    if (action === 'move') view.dispatch({ selection: { anchor: 2 } });
    if (action === 'edit') type(view, ' change');
    if (action === 'escape') key(view, 'Escape');
    if (action === 'composition') view.contentDOM.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    if (action === 'blur') window.dispatchEvent(new Event('blur'));
    if (action === 'mode') view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    if (action === 'destroy') close();
    answer.resolve(' stale');
    await delay(5);
    expect(ghost()).toBeNull();
  } finally { if (action !== 'destroy') close(); }
});

it('in Vim only works in Insert, and Escape dismisses and exits Insert', async () => {
  const { view, request, ghost, close } = mount({ vim: true });
  try {
    expect(requestAiCompletion(view)).toBe(false);
    expect(request).not.toHaveBeenCalled();
    const cm = getCM(view)!;
    Vim.handleKey(cm, 'A', 'user');
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    expect(key(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toContain('**the next step**');
    expect(cm.state.vim?.insertMode).toBe(true);
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    key(view, 'Escape');
    expect(ghost()).toBeNull();
    expect(cm.state.vim?.insertMode).toBeFalsy();
  } finally { close(); }
});

it('does not retain a ghost in Vim temporary Normal or request it in Replace', async () => {
  const { view, ghost, close } = mount({ vim: true });
  try {
    const cm = getCM(view)!;
    Vim.handleKey(cm, 'A', 'user');
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(ghost()).not.toBeNull());
    const pos = view.state.selection.main.head;
    Vim.handleKey(cm, '<C-o>', 'user');
    expect(view.state.selection.main.head).toBe(pos);
    expect(cm.state.vim?.insertMode).toBeFalsy();
    await vi.waitFor(() => expect(ghost()).toBeNull());
    Vim.handleKey(cm, '<Esc>', 'user');
    if (cm.state.vim?.insertMode) Vim.handleKey(cm, '<Esc>', 'user');
    Vim.handleKey(cm, 'R', 'user');
    expect(cm.state.overwrite).toBe(true);
    expect(requestAiCompletion(view)).toBe(false);
  } finally { close(); }
});

it('coalesces repeated requests and ignores responses from the previous provider or credentials', async () => {
  const answer = deferred();
  let generation = 0;
  const { view, request, ghost, close } = mount({ request: vi.fn(() => answer.promise), generation: () => generation });
  try {
    expect(requestAiCompletion(view)).toBe(true);
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
    expect(requestAiCompletion(view)).toBe(true);
    generation++;
    answer.resolve(' stale');
    await delay(15);
    expect(ghost()).toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  } finally { close(); }
});

it('does not request for off mode, and the wiki picker owns Tab', async () => {
  const disabled = mount({ mode: 'off' });
  try { expect(requestAiCompletion(disabled.view)).toBe(false); }
  finally { disabled.close(); }

  const { view, ghost, request, close } = mount({ mode: 'automatic', text: 'See also this note [[¦]]' });
  try {
    type(view, 'A');
    await vi.waitFor(() => expect(view.dom.querySelector('.wb-caret-completions')).not.toBeNull());
    expect(requestAiCompletion(view)).toBe(false);
    expect(ghost()).toBeNull();
    expect(key(view, 'Tab')).toBe(true);
    expect(view.state.sliceDoc()).toBe('See also this note [[Alpha]]');
    expect(request).not.toHaveBeenCalled();
  } finally { close(); }
});

function stateAt(text: string) {
  const pos = text.indexOf('¦');
  return newEditorState(text.replace('¦', ''), { anchor: pos, head: pos }, false, false, hooks);
}

it.each([
  '---\nsecret: value¦\n---\n\nBody', '```js\nconst abc = 123¦\n```',
  'A table\n\n| Foo | Bar |\n| --- | --- |\n| xyz¦ | xyz |',
  'Some text then [[sec¦]]', 'Some text #tag¦', 'Some text ==¦==',
  'Some text `in literal¦`', 'Some text %% hidden¦ %%',
])('withholds even explicit requests in structured edit contexts: %s', text => {
  expect(completionContext(stateAt(text), true)).toBeUndefined();
});

it('excludes properties and only sends a bounded, caret-centered document slice', () => {
  const source = stateAt('---\nsecret: value\n---\n\nMy sentence¦ still here');
  expect(completionContext(source, false)).toBeUndefined();
  expect(completionContext(source, true)).toEqual({ prefix: '\nMy sentence', suffix: ' still here' });
  const bounded = completionContext(stateAt(`${'P'.repeat(8000)}¦${'S'.repeat(3000)}`), true);
  expect(bounded).toEqual({ prefix: 'P'.repeat(6000), suffix: 'S'.repeat(1500) });
});

it('rejects blank, oversized, unsafe-control, and duplicate insertions while keeping Markdown whitespace', () => {
  const context = { prefix: 'Hello', suffix: ' this exists' };
  for (const candidate of [' ', '\u202Eabc', ' this exists', 'x'.repeat(4097), 'abcd\n'.repeat(13)]) {
    expect(safeAiInsertion(candidate, context)).toBeUndefined();
  }
  expect(safeAiInsertion(' **something**\r\n- an item', context)).toBe(' **something**\n- an item');
});
