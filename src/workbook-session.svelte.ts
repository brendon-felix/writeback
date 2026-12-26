import { FileSession } from './file-session.svelte';
import { desktop } from './native';
import type { Workbook } from './xlsx-table';

export class WorkbookSession extends FileSession {
  constructor(root: string, path: string, modifiedMs: number, revision: string, readonly book: Workbook) { super(root, path, modifiedMs, revision); }

  edit(sheet: number, row: number, column: number, value: string) {
    try {
      this.book.edit(sheet, row, column, value);
      this.version++;
      this.problem = '';
    } catch (reason) { this.problem = reason instanceof Error ? reason.message : String(reason); }
  }

  protected async write() {
    this.revision = await desktop.saveEditable(this.root, this.path, this.revision, this.book.save());
  }
}

export async function openWorkbook(root: string, path: string, modifiedMs: number) {
  const [{ bytes, revision }, { readWorkbook }] = await Promise.all([desktop.readEditable(root, path), import('./xlsx-table')]);
  return new WorkbookSession(root, path, modifiedMs, revision, readWorkbook(bytes));
}
