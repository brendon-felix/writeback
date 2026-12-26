type Entry<T> = { key: string; value: T; size: number; refs: number; dropped: boolean; dispose?: () => void };
export type Held<T> = Readonly<Pick<Entry<T>, 'key' | 'value'>>;

/** Keeps finished previews after their cards go away. Whatever is on screen is never thrown out. */
export class PreviewCache<T> {
  private entries = new Map<string, Entry<T>>();
  private total = 0;
  constructor(readonly budget: number) {}

  /** Release what this returns. */
  acquire(key: string): Held<T> | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.entries.set(key, entry);
    entry.refs++;
    return entry;
  }

  /** Adds or replaces a preview. The caller holds it until it is released. */
  put(key: string, value: T, size: number, dispose?: () => void): Held<T> {
    const previous = this.entries.get(key);
    if (previous) this.drop(previous);
    const entry: Entry<T> = { key, value, size, dispose, refs: 1, dropped: false };
    this.entries.set(key, entry);
    this.total += size;
    this.trim();
    return entry;
  }

  release(held: Held<T> | undefined) {
    const entry = held as Entry<T> | undefined;
    if (!entry) return;
    entry.refs--;
    if (entry.dropped) { if (!entry.refs) entry.dispose?.(); }
    else this.trim();
  }

  clear() { for (const entry of [...this.entries.values()]) this.drop(entry); }

  private drop(entry: Entry<T>) {
    this.entries.delete(entry.key);
    this.total -= entry.size;
    entry.dropped = true;
    if (!entry.refs) entry.dispose?.();
  }

  private trim() {
    if (this.total <= this.budget) return;
    for (const entry of [...this.entries.values()]) {
      if (this.total <= this.budget) return;
      if (!entry.refs) this.drop(entry);
    }
  }
}

const MB = 1024 * 1024;
export type AttachmentPreview = { url?: string; ratio?: number; diagram?: HTMLElement; table?: { rows: string[][]; label: string } };
export const attachmentPreviews = new PreviewCache<AttachmentPreview>(96 * MB);
/** `dark` is for previews drawn differently in dark mode, such as whiteboards. */
export const attachmentKey = (path: string, modifiedMs: number, dark = false) => `${modifiedMs}${dark ? ' dark' : ''}\n${path}`;

const files = new PreviewCache<ArrayBuffer>(64 * MB);
/** Read a file, or reuse its bytes while its modification time stays the same. Each caller gets its own copy. */
export async function readFileOnce(root: string, path: string, modifiedMs: number | undefined, read: () => Promise<ArrayBuffer>) {
  if (!modifiedMs) return read();
  const key = `${modifiedMs}\n${root}\n${path}`;
  const known = files.acquire(key);
  if (known) { files.release(known); return known.value.slice(0); }
  const bytes = await read();
  if (bytes.byteLength <= 16 * MB) files.release(files.put(key, bytes.slice(0), bytes.byteLength));
  return bytes;
}

export function sameBytes(a: ArrayBuffer | undefined, b: ArrayBuffer) {
  if (!a || a.byteLength !== b.byteLength) return false;
  const left = new Uint8Array(a), right = new Uint8Array(b);
  return left.every((byte, i) => byte === right[i]);
}
