import type { Search } from 'lucide-svelte';

export type AppCommand = {
  id: string;
  label: string;
  run: () => void;
  icon?: typeof Search;
  shortcut?: string;
  detail?: string;
  keywords?: string;
};

/** Keep context order when idle, but prefer names to keywords when searching. */
export function searchCommands(commands: readonly AppCommand[], query: string): AppCommand[] {
  const normalize = (text: string) => text.toLowerCase().trim().replace(/\s+/g, ' ');
  const phrase = normalize(query);
  if (!phrase) return [...commands];
  const words = phrase.split(' ');
  return commands.flatMap(command => {
    const name = normalize(command.label);
    const haystack = normalize(`${name} ${command.id} ${command.detail ?? ''} ${command.shortcut ?? ''} ${command.keywords ?? ''}`);
    if (!words.every(word => haystack.includes(word))) return [];
    const score = name === phrase ? 0 : name.startsWith(phrase) ? 1 : name.includes(phrase) ? 2 : words.every(word => name.includes(word)) ? 3 : 4;
    return [{ command, score }];
  }).sort((a, b) => a.score - b.score).map(({ command }) => command);
}

export type VimPalettePrompt = {
  initial: string;
  commands: readonly AppCommand[];
  submit: (value: string) => void;
  cancel: () => void;
};

export function paletteResults(commands: readonly AppCommand[], query: string, vim?: VimPalettePrompt) {
  const matches = searchCommands(vim ? [...commands, ...vim.commands] : commands, query);
  if (!vim || !query.trim()) return matches;
  const raw: AppCommand = { id: 'vim:raw', label: `Run :${query.trim()}`, detail: 'Vim Ex command', run: () => vim.submit(query) };
  // Prefer actions for plain-language searches, but leave Ex-like input (ranges,
  // flags, known commands and abbreviations) selected as typed. :s is not :set.
  const text = query.trim().toLowerCase();
  const word = text.split(/\s+/)[0];
  const looksLikeEx = !/^[a-z][\w-]*(?:\s+[a-z][\w-]*)*$/.test(text) || vim.commands.some(command =>
    command.label.slice(1).startsWith(word) || command.keywords?.split(' ').includes(word));
  const first = matches[0];
  if (first && commands.includes(first) && (!looksLikeEx || first.label.toLowerCase() === text)) {
    return [...matches, raw];
  }
  return [raw, ...matches];
}
