/** An open file with its own editor. Saves run one at a time and never replace a revision that wasn't read. */
export abstract class FileSession {
  version = $state(0);
  saved = $state(0);
  saving = $state(false);
  problem = $state('');
  path = $state('');
  protected pending?: Promise<boolean>;

  constructor(readonly root: string, path: string, readonly modifiedMs: number, protected revision: string) { this.path = path; }

  /** Write the current contents and update `revision`. */
  protected abstract write(): Promise<void>;

  get dirty() { return this.version !== this.saved; }

  async flush(): Promise<boolean> {
    if (this.pending && !await this.pending) return false;
    if (!this.dirty) return true;
    // Another caller may have started a save when an earlier write settled.
    if (this.pending) return this.flush();
    const version = this.version;
    this.saving = true;
    this.pending = (async () => {
      try {
        await this.write();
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
