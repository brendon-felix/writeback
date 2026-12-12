import { CodeMirror, Vim } from '@replit/codemirror-vim';

export type AppCommand = { id: string; label: string; run: () => void };
type Entry = { label: string; command: string; kind: 'Vim' | 'Writeback'; aliases?: string[] };
const exEntries: Entry[] = [
  ['write', 'Save current note', 'w'], ['undo', 'Undo', 'u'], ['redo', 'Redo', 'red'],
  ['nohlsearch', 'Clear search highlighting', 'noh'], ['substitute', 'Replace text', 's'],
  ['set', 'Set Vim options', 'se'], ['delete', 'Delete lines', 'd'], ['yank', 'Yank lines', 'y'],
  ['put', 'Put register contents', 'pu'], ['join', 'Join lines', 'j'], ['sort', 'Sort lines', 'sor'],
  ['normal', 'Run Normal mode keys', 'norm'], ['global', 'Run a command on matching lines', 'g'],
  ['registers', 'Show registers', 'reg'], ['marks', 'Show marks', 'marks'],
].map(([command, label, alias]) => ({ label, command, kind: 'Vim', aliases: [alias] }));
type Quit = (all: boolean, discard: boolean) => void;
const bindings = new WeakMap<object, { commands: () => readonly AppCommand[]; save: () => void; quit?: Quit }>();
const quitEntries: Entry[] = [
  { command: 'q', label: 'Close tab', kind: 'Vim', aliases: ['quit'] },
  { command: 'q!', label: 'Discard unsaved changes and close tab', kind: 'Vim', aliases: ['quit!'] },
  { command: 'qa', label: 'Save and quit Writeback', kind: 'Vim', aliases: ['qall', 'quitall'] },
  { command: 'qa!', label: 'Discard unsaved changes and quit Writeback', kind: 'Vim', aliases: ['qall!', 'quitall!'] },
  { command: 'wq', label: 'Save and close tab', kind: 'Vim', aliases: ['x', 'xit'] },
  { command: 'wqa', label: 'Save all and quit Writeback', kind: 'Vim', aliases: ['wqall', 'xa', 'xall'] },
];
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
  // Let the adapter finish cleaning up the Ex prompt before opening another UI.
  if (command) queueMicrotask(() => { if (bindings.get(cm) === binding) command.run(); });
});

function score(entry: Entry, input: string) {
  const name = entry.command.toLowerCase();
  const label = entry.label.toLowerCase();
  if (name === input || entry.aliases?.includes(input)) return 0;
  if (label === input) return 1;
  if (name.startsWith(input) || label.startsWith(input)) return 2;
  if (label.includes(input)) return 3;
  return Infinity;
}

let promptId = 0;
export function bindVimPrompt(cm: CodeMirror, commands: readonly AppCommand[] | (() => readonly AppCommand[]), save: () => void, quit?: Quit) {
  const available = typeof commands === 'function' ? commands : () => commands;
  bindings.set(cm, { commands: available, save, quit });
  const openDialog = cm.openDialog;
  cm.openDialog = function (template, callback, options) {
    // Enhance only the adapter's colon dialog. Searches and confirmations still use the stock path.
    const input = template.querySelector('input');
    if (!input || input.previousSibling?.textContent !== ':' || !callback) {
      return openDialog.call(this, template, callback, options);
    }
    const entries: Entry[] = [exEntries[0], ...(quit ? quitEntries : []), ...available().map(item => ({
      label: item.label, command: `writeback ${item.id}`, kind: 'Writeback' as const,
    })), ...exEntries.slice(1)];
    const runEx = callback;
    const doc = template.ownerDocument;
    const list = doc.createElement('div');
    list.id = `wb-vim-commands-${++promptId}`;
    list.className = 'wb-vim-command-list';
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Available commands');
    template.classList.add('wb-vim-command-prompt');
    template.append(list);
    input.setAttribute('aria-label', 'Vim and Writeback commands');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-controls', list.id);
    input.setAttribute('aria-autocomplete', 'list');
    let matches: Entry[] = [];
    let active = -1;
    let previous = '';
    let close: () => void;
    function select(index: number) {
      active = index;
      for (let i = 0; i < list.children.length; i++) list.children[i].setAttribute('aria-selected', String(i === active));
      const item = list.children[active];
      if (item) {
        input!.setAttribute('aria-activedescendant', item.id);
        item.scrollIntoView?.({ block: 'nearest' });
      } else input!.removeAttribute('aria-activedescendant');
    }
    function render() {
      previous = input!.value;
      const query = previous.trim().toLowerCase();
      // Range expressions, substitutions and Ex arguments remain free-form Vim input.
      matches = /^[a-z ]*!?$/.test(query) ? entries.map(entry => ({ entry, rank: score(entry, query) }))
        .filter(match => Number.isFinite(match.rank)).sort((a, b) => a.rank - b.rank).map(match => match.entry) : [];
      list.replaceChildren();
      list.hidden = !matches.length;
      input!.setAttribute('aria-expanded', String(!!matches.length));
      matches.forEach((entry, i) => {
        const row = doc.createElement('div');
        row.id = `${list.id}-${i}`;
        row.setAttribute('role', 'option');
        const name = doc.createElement('span');
        name.textContent = entry.kind === 'Vim' ? `:${entry.command}` : entry.label;
        const detail = doc.createElement('small');
        detail.textContent = entry.kind === 'Vim' ? entry.label : entry.kind;
        row.append(name, detail);
        row.addEventListener('mousedown', event => event.preventDefault());
        row.addEventListener('click', () => { close(); runEx(entry.command); });
        list.append(row);
      });
      select(-1);
    }
    function submit(raw: string) {
      const exact = matches.find(entry => entry.kind === 'Writeback' && entry.label.toLowerCase() === raw.trim().toLowerCase());
      runEx(matches[active]?.command ?? exact?.command ?? raw);
    }
    close = openDialog.call(this, template, submit, {
      ...options,
      onInput(event: Event, value: string, setValue: Function) {
        options?.onInput?.(event, value, setValue);
        render();
      },
      onKeyDown(event: KeyboardEvent, value: string, setValue: Function) {
        if (event.isComposing && event.key === 'Enter') return true;
        if (!event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey && matches.length
          && ['ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) {
          event.preventDefault();
          event.stopPropagation();
          const step = event.key === 'ArrowUp' || (event.key === 'Tab' && event.shiftKey) ? -1 : 1;
          select(active < 0 ? (step > 0 ? 0 : matches.length - 1) : (active + step + matches.length) % matches.length);
          return true;
        }
        return options?.onKeyDown?.(event, value, setValue);
      },
      onKeyUp(event: KeyboardEvent, value: string, setValue: Function) {
        options?.onKeyUp?.(event, value, setValue);
        if (input.value !== previous) render();
      },
    });
    render();
    return close;
  };
  return () => { cm.openDialog = openDialog; bindings.delete(cm); };
}
