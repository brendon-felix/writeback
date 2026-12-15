import { desktop } from './native';
import type { Workbook } from './xlsx-table';

export class WorkbookSession {
  version = $state(0);
  saved = $state(0);
  saving = $state(false);
  problem = $state('');
  private pending?: Promise<boolean>;

  constructor(readonly root: string, public path: string, readonly modifiedMs: number, private revision: string, readonly book: Workbook) {}

  get dirty() { return this.version !== this.saved; }

  edit(sheet: number, row: number, column: number, value: string) {
    try {
      this.book.edit(sheet, row, column, value);
      this.version++;
      this.problem = '';
    } catch (reason) { this.problem = reason instanceof Error ? reason.message : String(reason); }
  }

  async flush(): Promise<boolean> {
    if (this.pending && !await this.pending) return false;
    if (!this.dirty) return true;
    // Another caller may have started a save when an earlier write settled.
    if (this.pending) return this.flush();
    const version = this.version;
    this.saving = true;
    this.pending = (async () => {
      try {
        this.revision = await desktop.saveWorkbook(this.root, this.path, this.revision, this.book.save());
        this.saved = version;
        this.problem = '';
        return true;
      } catch (reason) {
        this.problem = reason instanceof Error ? reason.message : String(reason);
        return false;
      }
    })().finally(() => { this.pending = undefined; this.saving = false; });
    if (!await this.pending) return false;
    return this.dirty ? this.flush() : true;
  }

  async settle() { if (this.pending) await this.pending; }
}

export async function openWorkbook(root: string, path: string, modifiedMs: number) {
  const [bytes, { readWorkbook }] = await Promise.all([desktop.readAttachment(root, path), import('./xlsx-table')]);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const revision = [...hash].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return new WorkbookSession(root, path, modifiedMs, revision, readWorkbook(bytes));
}
