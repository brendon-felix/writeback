import { CodeMirror, Vim } from '@replit/codemirror-vim';
import { Terminal } from 'lucide-svelte';
import type { AppCommand, VimPalettePrompt } from './command-palette';

type Entry = [command: string, label: string, aliases?: string];
const exEntries: Entry[] = [
  ['write', 'Save current note', 'w'], ['undo', 'Undo', 'u'], ['redo', 'Redo', 'red'],
  ['nohlsearch', 'Clear search highlighting', 'noh'], ['substitute', 'Replace text', 's'],
  ['set', 'Set Vim options', 'se'], ['delete', 'Delete lines', 'd'], ['yank', 'Yank lines', 'y'],
  ['put', 'Put register contents', 'pu'], ['join', 'Join lines', 'j'], ['sort', 'Sort lines', 'sor'],
  ['normal', 'Run Normal mode keys', 'norm'], ['global', 'Run a command on matching lines', 'g'],
  ['registers', 'Show registers', 'reg'], ['marks', 'Show marks'],
];
const quitEntries: Entry[] = [
  ['q', 'Close tab', 'quit'], ['q!', 'Discard unsaved changes and close tab', 'quit!'],
  ['qa', 'Save and quit Writeback', 'qall quitall'], ['qa!', 'Discard unsaved changes and quit Writeback', 'qall! quitall!'],
  ['wq', 'Save and close tab', 'x xit'], ['wqa', 'Save all and quit Writeback', 'wqall xa xall'],
];

type Quit = (all: boolean, discard: boolean) => void;
const bindings = new WeakMap<object, { commands: () => readonly AppCommand[]; save: () => void; quit?: Quit }>();
function defineQuit(name: string, prefix: string, all: boolean, canDiscard: boolean) {
  Vim.defineEx(name, prefix, (cm, params) => {
    const binding = bindings.get(cm);
    const suffix = params.argString?.trim() ?? '';
    if (!binding?.quit || (suffix !== '' && suffix !== '!')) return;
    queueMicrotask(() => {
      if (bindings.get(cm) === binding) binding.quit?.(all, canDiscard && suffix === '!');
    });
  });
}
defineQuit('quit', 'q', false, true);
defineQuit('qall', 'qa', true, true);
defineQuit('quitall', 'quita', true, true);
defineQuit('wq', 'wq', false, false);
defineQuit('xit', 'x', false, false);
defineQuit('wqall', 'wqa', true, false);
defineQuit('xall', 'xa', true, false);
const previousSave = CodeMirror.commands.save;
CodeMirror.commands.save = (cm: CodeMirror) => {
  const binding = bindings.get(cm);
  if (binding) binding.save();
  else previousSave?.(cm);
};
Vim.defineEx('writeback', 'writeback', (cm, params) => {
  const binding = bindings.get(cm);
  const command = binding?.commands().find(item => item.id === params.argString?.trim());
  if (command) queueMicrotask(() => { if (bindings.get(cm) === binding) command.run(); });
});

export function bindVimPrompt(cm: CodeMirror, commands: () => readonly AppCommand[], save: () => void,
  quit: Quit | undefined, show: (prompt: VimPalettePrompt) => boolean) {
  const binding = { commands, save, quit };
  bindings.set(cm, binding);
  const openDialog = cm.openDialog;
  cm.openDialog = function (template, callback, options) {
    const input = template.querySelector('input');
    // Use Vim's own colon prompt trigger, so Insert mode, searches and confirmations
    // keep their stock behavior, and visual selections/counts keep their Ex ranges.
    if (input?.previousSibling?.textContent === ':' && callback) {
      const initial: string = options?.value ?? '';
      const submit = (value: string) => { if (bindings.get(cm) === binding) callback(value); };
      const entries = [...exEntries, ...(quit ? quitEntries : [])];
      const cancel = () => {
        if (bindings.get(cm) === binding) {
          // Run Vim's prompt cancellation to reset pending input and search highlights.
          options?.onKeyDown?.(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }), '', () => {});
        }
      };
      if (show({ initial, submit, cancel, commands: entries.map(([command, label, aliases]) => ({
        id: `vim:${command}`, label: `:${command}`, detail: label, keywords: aliases, icon: Terminal,
        run: () => submit(initial + command),
      })) })) return () => {};
    }
    return openDialog.call(this, template, callback, options);
  };
  return () => { cm.openDialog = openDialog; bindings.delete(cm); };
}
