// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';
import { newEditorState } from './editor';
import { bindVimPrompt } from './vim-prompt';
import type { VimPalettePrompt } from './command-palette';

let view: EditorView | undefined;
let unbind: (() => void) | undefined;
afterEach(() => { unbind?.(); view?.destroy(); });
function start() {
  const save = vi.fn(), open = vi.fn(), quit = vi.fn();
  const show = vi.fn((_prompt: VimPalettePrompt) => true);
  view = new EditorView({ parent: document.body, state: newEditorState('alpha\nbeta\ngamma', { head: 0, anchor: 0 }, false, true, { onUpdate() {}, follow() {} }) });
  const cm = getCM(view)!;
  unbind = bindVimPrompt(cm, () => [{ id: 'quick-open', label: 'Quick Open', run: open }], save, quit, show);
  const handle = (key: string) => Vim.handleKey(cm, key, 'user');
  const prompt = () => show.mock.lastCall![0];
  return { view, cm, save, open, quit, show, handle, prompt };
}

it('routes only the Vim colon dialog to the palette', async () => {
  const { view, open, show, handle, prompt } = start();
  handle('i');
  handle(':');
  expect(show).not.toHaveBeenCalled();
  handle('<Esc>');
  handle(':');
  expect(prompt().commands.map(command => command.label)).toContain(':write');
  expect(view.dom.querySelector('.cm-vim-panel')).toBeNull();
  prompt().submit('writeback quick-open');
  await Promise.resolve();
  expect(open).toHaveBeenCalledOnce();
  handle('/');
  expect(view.dom.querySelector('.cm-vim-panel input')).not.toBeNull();
  expect(show).toHaveBeenCalledOnce();
});

it.each([
  ['q', false, false], ['quit', false, false], ['q!', false, true],
  ['qa', true, false], ['qa!', true, true], ['quitall!', true, true],
  ['wq', false, false], ['x', false, false], ['wqa', true, false], ['xa', true, false],
] as const)('routes :%s through the editor-scoped quit handler', async (command, all, discard) => {
  const { view, quit, handle, prompt } = start();
  handle(':');
  prompt().submit(command);
  await Promise.resolve();
  expect(quit).toHaveBeenCalledExactlyOnceWith(all, discard);
  expect(view.dom.querySelector('.cm-vim-panel')).toBeNull();
});

it('preserves raw Ex commands with ranges and connects :w to the workspace save', () => {
  const { view, save, handle, prompt } = start();
  handle(':');
  prompt().submit('2,3s/a/A/g');
  expect(view.state.sliceDoc()).toBe('alpha\nbetA\ngAmmA');
  handle(':');
  prompt().submit('w');
  expect(save).toHaveBeenCalledOnce();
});

it('preserves the visual selection range in the palette', () => {
  const { view, handle, prompt } = start();
  handle('V');
  handle(':');
  expect(prompt().initial).toBe("'<,'>");
  prompt().submit(`${prompt().initial}s/a/A/g`);
  expect(view.state.sliceDoc()).toBe('AlphA\nbeta\ngamma');
});

it('clears a pending Vim count on palette cancellation', () => {
  const { handle, prompt } = start();
  handle('2');
  handle(':');
  expect(prompt().initial).toBe('.,.+1');
  prompt().cancel();
  handle(':');
  expect(prompt().initial).toBe('');
});

it('uses the stock Ex dialog when the workspace cannot open the palette', () => {
  const { view, handle, show } = start();
  show.mockReturnValue(false);
  handle(':');
  expect(view.dom.querySelector('.cm-vim-panel input')).not.toBeNull();
});
