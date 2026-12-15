// @vitest-environment jsdom
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { workbookFixture } from '../scripts/workbook-fixture';
import { readWorkbook } from './xlsx-table';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('XLSX cells', () => {
  it('updates plain cells while retaining formulas and untouched package parts', () => {
    const original = workbookFixture();
    const book = readWorkbook(original);
    expect(book.sheets.map(sheet => sheet.name)).toEqual(['Budget', 'Notes']);
    expect(book.grid(0).rows[0]).toEqual(['Apples', '3', '6']);
    expect(book.grid(0).readonly(0, 2)).toBe(true);
    book.edit(0, 0, 2, 'Never applied');
    book.edit(0, 0, 1, '12.');
    book.edit(0, 0, 1, '12.5');
    book.edit(0, 0, 0, '_x0041_ & <fruit>');
    book.edit(0, 1, 0, 'Inserted in a sparse row');
    book.expand(0, 'row');
    book.expand(0, 'column');
    book.edit(0, 2, 3, 'New row and column');
    const saved = book.save();
    const reopened = readWorkbook(saved.slice().buffer as ArrayBuffer);
    expect(reopened.grid(0).rows[0]).toEqual(['_x0041_ & <fruit>', '12.5', '6']);
    expect(reopened.grid(0).rows[1][0]).toBe('Inserted in a sparse row');
    expect(reopened.grid(0).rows[2][3]).toBe('New row and column');
    const output = unzipSync(saved);
    const input = unzipSync(new Uint8Array(original));
    for (const path of Object.keys(input).filter(path => !['xl/workbook.xml', 'xl/worksheets/sheet1.xml'].includes(path))) {
      expect(output[path]).toEqual(input[path]);
    }
    expect(text(output['xl/workbook.xml'])).toContain('fullCalcOnLoad="1"');
    const changed = text(output['xl/worksheets/sheet1.xml']);
    expect(changed).toContain('<f>B1*2</f>');
    expect(changed).toContain('r="B1" t="n"><v>12.5</v>');
  });

  it('leaves protected sheets read-only', () => {
    const book = readWorkbook(workbookFixture(true));
    expect(book.grid(0).locked).toBe(true);
    book.edit(0, 0, 0, 'Ignored');
    expect(book.grid(0).rows[0][0]).toBe('Apples');
  });

  it('rejects packages beyond the expansion budget', () => {
    const data = zipSync({ 'huge.xml': new Uint8Array(33 * 1024 * 1024) });
    expect(() => readWorkbook(data.slice().buffer as ArrayBuffer)).toThrow('too large to expand');
  });
});
