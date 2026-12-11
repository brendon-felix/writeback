import { invoke, isTauri } from '@tauri-apps/api/core';
import { Vim } from '@replit/codemirror-vim';

const installed = new WeakSet<ReturnType<typeof Vim.getRegisterController>>();

async function copyYank(text: string) {
  if (isTauri()) await invoke('plugin:clipboard-manager|write_text', { text });
  else await navigator.clipboard.writeText(text);
}

export function installVimClipboard() {
  const registers = Vim.getRegisterController();
  if (installed.has(registers)) return;
  installed.add(registers);
  const pushText = registers.pushText.bind(registers);
  registers.pushText = (...args) => {
    pushText(...args);
    const [name, operator] = args;
    // Mirror the finalized unnamed yank, including Vim's linewise newline
    // and blockwise text. Vim's :yank uses register 0 by default.
    if (operator !== 'yank' || (name && name !== '"' && name !== '0')) return;
    const text = registers.getRegister('"').toString();
    if (text) void copyYank(text).catch(error => console.warn('Could not copy Vim yank to clipboard:', error));
  };
}
