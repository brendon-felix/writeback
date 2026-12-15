export type Delimiter = ',' | '\t';
type Cell = { value: string; from: number; to: number };
type Row = { cells: Cell[]; end: number };
export type DelimitedTable = { rows: Row[]; columns: number; newline: string };

export function tableDelimiter(path?: string): Delimiter | undefined {
  return /\.csv$/i.test(path ?? '') ? ',' : /\.tsv$/i.test(path ?? '') ? '\t' : undefined;
}

// Keep source offsets so editing one cell doesn't reserialize untouched cells.
export function parseDelimited(text: string, delimiter: Delimiter, maxRows = 10_000): DelimitedTable {
  const rows: Row[] = [];
  let columns = 0, index = text.charCodeAt(0) === 0xfeff ? 1 : 0, newline = '';
  while (index < text.length && rows.length < maxRows) {
    const cells: Cell[] = [];
    for (;;) {
      const from = index;
      let value = '';
      if (text[index] === '"') {
        index++;
        let closed = false;
        while (index < text.length) {
          const quote = text.indexOf('"', index);
          if (quote === -1) break;
          value += text.slice(index, quote);
          index = quote + 1;
          if (text[index] !== '"') { closed = true; break; }
          value += '"';
          index++;
        }
        if (!closed || index < text.length && text[index] !== delimiter && text[index] !== '\r' && text[index] !== '\n') {
          throw new Error('Invalid quoted cell. Open Source to repair the file.');
        }
      } else {
        while (index < text.length && text[index] !== delimiter && text[index] !== '\r' && text[index] !== '\n') index++;
        value = text.slice(from, index);
      }
      cells.push({ value, from, to: index });
      if (cells.length > 200) throw new Error('This file has too many columns for the grid. Open Source to edit it.');
      if (text[index] !== delimiter) break;
      index++;
    }
    rows.push({ cells, end: index });
    columns = Math.max(columns, cells.length);
    if (text[index] === '\r' || text[index] === '\n') {
      const ending = text[index] === '\r' && text[index + 1] === '\n' ? '\r\n' : text[index];
      newline ||= ending;
      index += ending.length;
    }
  }
  return { rows, columns, newline: newline || '\n' };
}

function encode(value: string, delimiter: Delimiter) {
  return !value || value.includes(delimiter) || /["\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function editDelimitedCell(text: string, row: Row, column: number, value: string, delimiter: Delimiter) {
  const cell = row.cells[column];
  if ((cell?.value ?? '') === value) return text;
  const encoded = encode(value, delimiter);
  return cell ? text.slice(0, cell.from) + encoded + text.slice(cell.to)
    : text.slice(0, row.end) + delimiter.repeat(column - row.cells.length + 1) + encoded + text.slice(row.end);
}

export function appendDelimitedRow(text: string, table: DelimitedTable, delimiter: Delimiter) {
  const record = table.columns > 1 ? delimiter.repeat(table.columns - 1) : '""';
  return text + (table.rows.length && !/[\r\n]$/.test(text) ? table.newline : '') + record + table.newline;
}

export function appendDelimitedColumn(text: string, table: DelimitedTable, delimiter: Delimiter) {
  if (!table.rows.length) return text + delimiter + table.newline;
  const row = table.rows.find(row => row.cells.length === table.columns)!;
  return text.slice(0, row.end) + delimiter + text.slice(row.end);
}

export function columnName(index: number) {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
}
