// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { newEditorState } from './editor';
import { bindVimPrompt } from './vim-prompt';

let view: EditorView | undefined;
let unbind: (() => void) | undefined;
afterEach(() => { unbind?.(); view?.destroy(); });
function start() {
  const save = vi.fn(), open = vi.fn(), quit = vi.fn();
  view = new EditorView({ parent: document.body, state: newEditorState('alpha\nbeta\ngamma', { head: 0, anchor: 0 }, false, true, { onUpdate() {}, follow() {} }) });
  const cm = getCM(view)!;
  unbind = bindVimPrompt(cm, [{ id: 'quick-open', label: 'Quick Open', run: open }], save, quit);
  return { view, cm, save, open, quit };
}
function prompt(view: EditorView, key: string, value: string) {
  const input = view.dom.querySelector<HTMLInputElement>('.cm-vim-panel input')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  input.dispatchEvent(new KeyboardEvent('keydown', { key, keyCode: key === 'Enter' ? 13 : 40, bubbles: true, cancelable: true }));
}

it('offers both kinds of command and runs the selected app action', async () => {
  const { view, cm, open } = start();
  Vim.handleKey(cm, ':', 'user');
  expect(view.dom.querySelector('[role="listbox"]')?.textContent).toContain(':write');
  expect(view.dom.querySelector('[role="listbox"]')?.textContent).toContain('Quick Open');
  prompt(view, 'ArrowDown', 'quick');
  expect(view.dom.querySelector('[aria-selected="true"]')?.textContent).toContain('Quick Open');
  const input = view.dom.querySelector<HTMLInputElement>('.cm-vim-panel input')!;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, bubbles: true, cancelable: true }));
  await Promise.resolve();
  expect(open).toHaveBeenCalledOnce();
  expect(view.dom.querySelector('.cm-vim-panel')).toBeNull();
  expect(view.state.sliceDoc()).toBe('alpha\nbeta\ngamma');
});

it.each([
  ['q', false, false], ['quit', false, false], ['q!', false, true],
  ['qa', true, false], ['qa!', true, true], ['quitall!', true, true],
  ['wq', false, false], ['x', false, false], ['wqa', true, false], ['xa', true, false],
] as const)('routes :%s through the editor-scoped quit handler', async (command, all, discard) => {
  const { view, cm, quit } = start();
  Vim.handleKey(cm, ':', 'user');
  prompt(view, 'Enter', command);
  await Promise.resolve();
  expect(quit).toHaveBeenCalledExactlyOnceWith(all, discard);
  expect(view.dom.querySelector('.cm-vim-panel')).toBeNull();
});

it('preserves raw Ex commands with ranges and connects :w to the workspace save', () => {
  const { view, cm, save } = start();
  Vim.handleKey(cm, ':', 'user');
  prompt(view, 'Enter', '2,3s/a/A/g');
  expect(view.state.sliceDoc()).toBe('alpha\nbetA\ngAmmA');
  Vim.handleKey(cm, ':', 'user');
  prompt(view, 'Enter', 'w');
  expect(save).toHaveBeenCalledOnce();
  Vim.handleKey(cm, '/', 'user');
  expect(view.dom.querySelector('.cm-vim-panel input')).not.toBeNull();
  expect(view.dom.querySelector('[role="listbox"]')).toBeNull();
});
