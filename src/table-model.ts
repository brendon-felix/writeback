export type TableAlignment = '' | 'left' | 'center' | 'right';
export type MarkdownTable = { rows: string[][]; alignments: TableAlignment[] };

// A pipe preceded by an odd number of slashes belongs to the cell, even
// inside inline code or a wikilink. Keep the escapes in the Markdown model.
function splitRow(source: string) {
  const line = source.trim();
  const cells: string[] = [];
  let start = 0, slashes = 0;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (char === '|' && slashes % 2 === 0) {
      if (i !== 0) cells.push(line.slice(start, i).trim());
      start = i + 1;
    }
    slashes = char === '\\' ? slashes + 1 : 0;
  }
  if (start < line.length || !start) cells.push(line.slice(start).trim());
  return cells;
}

// The Lezer tree identifies the extent of the table. Parse raw rows so empty
// and missing cells retain their positions. Never discard overflow cells.
export function readTable(source: string): MarkdownTable | undefined {
  const [header, rule, ...body] = source.split('\n');
  if (!rule) return;
  const markers = splitRow(rule);
  if (!markers.length || markers.some(cell => !/^:?-+:?$/.test(cell))) return;
  const rows = [header, ...body].map(splitRow);
  if (rows[0].length !== markers.length || rows.some(row => row.length > markers.length)) return;
  for (const row of rows) while (row.length < markers.length) row.push('');
  const alignments = markers.map((cell): TableAlignment => cell.endsWith(':')
    ? cell.startsWith(':') ? 'center' : 'right'
    : cell.startsWith(':') ? 'left' : '');
  return { rows, alignments };
}

export function cellMarkdown(value: string) {
  return value.trim().replace(/\r\n?|\n/g, '<br>').replace(/(\\*)\|/g, (match, slashes: string) =>
    slashes.length % 2 ? match : `${slashes}\\|`);
}

// Match Obsidian's source formatting: at least three characters per column,
// including the alignment colons, and one space on each side of the field.
export function formatTable({ rows, alignments }: MarkdownTable) {
  const widths = alignments.map((_, column) => rows.reduce((width, row) => Math.max(width, row[column].length), 3));
  const line = (fields: string[]) => `| ${fields.join(' | ')} |`;
  const rule = line(alignments.map((alignment, column) => {
    const left = alignment === 'left' || alignment === 'center' ? ':' : '';
    const right = alignment === 'right' || alignment === 'center' ? ':' : '';
    return left + '-'.repeat(widths[column] - left.length - right.length) + right;
  }));
  const lines = rows.map(row => line(row.map((cell, column) => {
    const gap = widths[column] - cell.length;
    const left = alignments[column] === 'right' ? gap : alignments[column] === 'center' ? Math.floor(gap / 2) : 0;
    return ' '.repeat(left) + cell + ' '.repeat(gap - left);
  })));
  lines.splice(1, 0, rule);
  return lines.join('\n');
}

export function readTableClipboard(text: string) {
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').map(line => line.split('\t'));
}
