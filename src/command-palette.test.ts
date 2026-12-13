import { expect, it, vi } from 'vitest';
import { paletteResults, searchCommands } from './command-palette';

const run = () => {};
const wiki = { id: 'wiki', label: 'Insert Wikilink', keywords: 'wiki link internal', run };
const markdown = { id: 'markdown', label: 'Insert Markdown Link', keywords: 'url hyperlink', run };
const set = { id: 'vim:set', label: ':set', detail: 'Set Vim options', run };
const write = { id: 'vim:write', label: ':write', detail: 'Save current note', run };

it('ranks names above keywords and preserves command order for an empty query', () => {
  const commands = [wiki, markdown];
  expect(searchCommands(commands, ' ')).toEqual(commands);
  expect(searchCommands(commands, '  Insert   Markdown ')).toEqual([markdown]);
  expect(searchCommands(commands, 'link')).toEqual(commands);
  expect(searchCommands([{ ...wiki, keywords: 'markdown' }, markdown], 'markdown')[0]).toBe(markdown);
  expect(searchCommands(commands, 'wiki link')).toEqual([wiki]);
  expect(searchCommands(commands, 'no match')).toEqual([]);
});

it('distinguishes plain-language actions from literal Ex input in Vim', () => {
  const vim = { initial: '', commands: [set, write], submit: vi.fn(), cancel: vi.fn() };
  expect(paletteResults([wiki], '', vim)).toEqual([wiki, set, write]);
  expect(paletteResults([wiki], 's', vim)[0].id).toBe('vim:raw');
  expect(paletteResults([wiki], 'insert wikilink', vim)[0]).toBe(wiki);
  expect(paletteResults([wiki], 'wiki link', vim)[0]).toBe(wiki);
  expect(paletteResults([wiki], 'w', vim)[0].id).toBe('vim:raw');
  const raw = "'<,'>s/a/A/g";
  paletteResults([wiki], raw, vim)[0].run();
  expect(vim.submit).toHaveBeenCalledWith(raw);
});
