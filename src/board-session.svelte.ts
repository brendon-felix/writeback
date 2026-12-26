import { boardBounds, boardName, boardSuffix, isBlank, readBoard, writeBoard, type BoardItem, type BoardText, type MeasureLine } from './board';
import { FileSession } from './file-session.svelte';
import { desktop } from './native';

let canvas: CanvasRenderingContext2D | null | undefined;
export const measureLine: MeasureLine = (line, size) => {
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return line.length * size * .62;
  canvas.font = `${size}px ${getComputedStyle(document.documentElement).getPropertyValue('--font') || 'sans-serif'}`;
  return canvas.measureText(line).width;
};

/** A board has no file until something is drawn or typed on it. */
export class BoardSession extends FileSession {
  items = $state.raw<readonly BoardItem[]>([]);
  view = $state.raw({ x: 0, y: 0 });
  private past = $state.raw<(readonly BoardItem[])[]>([]);
  private future = $state.raw<(readonly BoardItem[])[]>([]);
  private typing?: string;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(root: string, path: string, modifiedMs: number, revision: string, items: readonly BoardItem[],
    private readonly draft?: { folder: string; created: (path: string) => void }) {
    super(root, path, modifiedMs, revision);
    this.items = items;
    const bounds = boardBounds(items, measureLine);
    if (bounds) this.view = { x: Math.min(0, bounds.x - 40), y: Math.min(0, bounds.y - 40) };
  }

  override get dirty() { return super.dirty && (!!this.path || !this.items.every(isBlank)); }
  get canUndo() { return this.past.length > 0; }
  get canRedo() { return this.future.length > 0; }

  private changed() {
    this.version++;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, 600);
  }

  private remember() {
    this.past = [...this.past.slice(-199), this.items];
    this.future = [];
  }

  add(item: BoardItem) {
    this.remember();
    this.items = [...this.items, item];
    this.changed();
  }

  /** Typing in one text box is a single undo step. */
  type(item: BoardText) {
    if (this.typing !== item.id) { this.remember(); this.typing = item.id; }
    this.items = this.items.some(old => old.id === item.id) ? this.items.map(old => old.id === item.id ? item : old) : [...this.items, item];
    this.changed();
  }

  /** Blank text is never written to disk, so dropping it here needs no save. */
  stopTyping() {
    const id = this.typing;
    this.typing = undefined;
    const item = this.items.find(item => item.id === id);
    if (!item || !isBlank(item)) return;
    const before = this.past.at(-1);
    if (before && !before.some(old => old.id === id)) { this.items = before; this.past = this.past.slice(0, -1); }
    else this.items = this.items.filter(old => old !== item);
  }

  undo() {
    const items = this.past.at(-1);
    if (!items) return;
    this.past = this.past.slice(0, -1);
    this.future = [...this.future, this.items];
    this.items = items;
    this.changed();
  }

  redo() {
    const items = this.future.at(-1);
    if (!items) return;
    this.future = this.future.slice(0, -1);
    this.past = [...this.past, this.items];
    this.items = items;
    this.changed();
  }

  protected async write() {
    const bytes = writeBoard(this.items, measureLine);
    if (this.path) {
      // Reading back a new file may have failed after it was created.
      if (!this.revision) this.revision = (await desktop.readEditable(this.root, this.path)).revision;
      this.revision = await desktop.saveEditable(this.root, this.path, this.revision, bytes);
      return;
    }
    const name = boardName + boardSuffix;
    const path = await desktop.importAttachment(this.root, name, new File([bytes as Uint8Array<ArrayBuffer>], name), this.draft?.folder ?? '');
    // Keep the path even if reading back fails, so a retry can't create a second file.
    this.path = path;
    this.draft?.created(path);
    this.revision = (await desktop.readEditable(this.root, path)).revision;
  }

  override async settle() {
    clearTimeout(this.timer);
    await super.settle();
  }

  /** Pick up a change made outside this editor. Unsaved edits are only replaced when asked. */
  async refresh(discard = false) {
    if (!this.path || this.pending || this.dirty && !discard) return;
    const version = this.version;
    try {
      const { revision, bytes } = await desktop.readEditable(this.root, this.path);
      if (!discard && (revision === this.revision || version !== this.version) || this.pending) return;
      const items = readBoard(bytes);
      if (!items) { this.problem = 'The file on disk is no longer an editable whiteboard.'; return; }
      clearTimeout(this.timer);
      this.items = items;
      this.revision = revision;
      this.past = this.future = [];
      this.typing = undefined;
      this.saved = ++this.version;
      this.problem = '';
    } catch (reason) { if (discard) this.problem = String(reason instanceof Error ? reason.message : reason); }
  }
}

/** Nothing if the SVG can only be shown as a picture. */
export async function openBoard(root: string, path: string, modifiedMs: number) {
  const { bytes, revision } = await desktop.readEditable(root, path);
  const items = readBoard(bytes);
  return items && new BoardSession(root, path, modifiedMs, revision, items);
}
