import { describe, expect, it } from 'vitest';
import { cellMarkdown, formatTable, readTable, readTableClipboard } from './table-model';

const original = '|a|Middle| x | r |\n|---|:---:|:---|---:|\n|longer|z|🍎|1|\n|q|abc| |12345|';

describe('Markdown table source', () => {
  it('matches Obsidian 1.15.1 after adding a row to an unpadded table', () => {
    const table = readTable(original)!;
    table.rows.push(['', '', '', '']);
    const expected = [
      '| a      | Middle | x   |     r |',
      '| ------ | :----: | :-- | ----: |',
      '| longer |   z    | 🍎  |     1 |',
      '| q      |  abc   |     | 12345 |',
      '|        |        |     |       |',
    ].join('\n');
    expect(formatTable(table)).toBe(expected);
    expect(readTable(expected)).toEqual(table);
  });

  it('matches the minimum width and raw Unicode lengths used by Obsidian', () => {
    const table = readTable('|a|b|c|d|e|\n|-|:-|:-:|-:|-|\n|漢字漢字|éééé|👨‍👩‍👧‍👦|X|a  b|')!;
    expect(formatTable(table)).toBe([
      '| a    | b        |      c      |   d | e    |',
      '| ---- | :------- | :---------: | --: | ---- |',
      '| 漢字漢字 | éééé | 👨‍👩‍👧‍👦 |   X | a  b |',
    ].join('\n'));
  });

  it('preserves escaped pipes, explicit empties and short rows without discarding overflow', () => {
    const source = String.raw`A | B | C
--- | --- | ---
[[Note\|Alias]] || end
| \`code\` |`;
    expect(readTable(source)?.rows).toEqual([
      ['A', 'B', 'C'], [String.raw`[[Note\|Alias]]`, '', 'end'], [String.raw`\`code\``, '', ''],
    ]);
    expect(readTable('|A|B|\n|-|-|\n|1|2|3|')).toBeUndefined();
  });

  it('escapes pipes only when needed and does not split a cell on its line breaks', () => {
    expect(cellMarkdown(' x|y\nnext ')).toBe(String.raw`x\|y<br>next`);
    expect(cellMarkdown(String.raw`[[Note\|Alias]]`)).toBe(String.raw`[[Note\|Alias]]`);
    expect(cellMarkdown(String.raw`a\\|b`)).toBe(String.raw`a\\\|b`);
    expect(readTableClipboard('a\tb\r\nc\t\r\n')).toEqual([['a', 'b'], ['c', '']]);
  });
});
