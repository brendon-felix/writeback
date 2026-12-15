import { describe, expect, it } from 'vitest';
import { appendDelimitedColumn, appendDelimitedRow, editDelimitedCell, parseDelimited } from './delimited-table';

describe('delimited tables', () => {
  it('handles a BOM, CRLF, escaped quotes, and embedded newlines', () => {
    const text = '\ufeff"Name",Description\r\nItem,"a,""b""\r\nc"\r\n';
    const table = parseDelimited(text, ',');
    expect(table.newline).toBe('\r\n');
    expect(table.rows.map(row => row.cells.map(cell => cell.value))).toEqual([['Name', 'Description'], ['Item', 'a,"b"\r\nc']]);
    expect(editDelimitedCell(text, table.rows[1], 0, 'Item, new', ',')).toBe('\ufeff"Name",Description\r\n"Item, new","a,""b""\r\nc"\r\n');
  });

  it('adds cells on ragged rows without rewriting the surrounding TSV', () => {
    const text = 'left\tright\nsecond';
    const table = parseDelimited(text, '\t');
    expect(editDelimitedCell(text, table.rows[1], 1, 'a\tb', '\t')).toBe('left\tright\nsecond\t"a\tb"');
    expect(appendDelimitedRow(text, table, '\t')).toBe('left\tright\nsecond\n\t\n');
    expect(appendDelimitedColumn(text, table, '\t')).toBe('left\tright\t\nsecond');
  });

  it('reads bounded previews without scanning past the requested rows', () => {
    expect(parseDelimited('first\n"unfinished', ',', 1).rows).toHaveLength(1);
    expect(() => parseDelimited('first\n"unfinished', ',')).toThrow('Invalid quoted cell');
  });
});
