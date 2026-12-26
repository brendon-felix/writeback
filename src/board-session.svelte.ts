import { boardBounds, boardName, boardSuffix, codeScale, isBlank, readBoard, readPreviews, writeBoard, type BoardItem, type BoardText, type EmbedPreview, type MeasureText } from './board';
import { FileSession } from './file-session.svelte';
import { textLines } from './board-text';
import { desktop } from './native';
import { joinPath } from './vault-tree';

let canvas: CanvasRenderingContext2D | null | undefined;
export const measureText: MeasureText = (text, size, { bold, italic, code }) => {
  canvas ??= document.createElement('canvas').getContext('2d');
  if (!canvas) return text.length * size * .62;
  const family = getComputedStyle(document.documentElement).getPropertyValue(code ? '--mono' : '--font') || 'sans-serif';
  canvas.font = `${italic ? 'italic ' : ''}${bold ? '700 ' : ''}${code ? size * codeScale : size}px ${family}`;
  return canvas.measureText(text).width;
};

/** A board has no file until something is drawn or typed on it. */
export class BoardSession extends FileSession {
  items = $state.raw<readonly BoardItem[]>([]);
  /** The board point at the top left of the pane, and the magnification. */
  view = $state.raw({ x: 0, y: 0, zoom: 1 });
  private past = $state.raw<(readonly BoardItem[])[]>([]);
  private future = $state.raw<(readonly BoardItem[])[]>([]);
  previews: Map<string, EmbedPreview>;
  private typing?: string;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(root: string, path: string, modifiedMs: number, revision: string, items: readonly BoardItem[],
    private readonly draft?: { folder: string; created: (path: string) => void }, previews = new Map<string, EmbedPreview>()) {
    super(root, path, modifiedMs, revision);
    this.items = items;
    this.previews = previews;
    const bounds = boardBounds(items, measureText, previews);
    if (bounds) this.view = { x: Math.min(0, bounds.x - 40), y: Math.min(0, bounds.y - 40), zoom: 1 };
  }

  override get dirty() { return super.dirty && (!!this.path || !this.items.every(isBlank)); }
  /** Where links on this board are resolved from, even before it has a file. */
  get location() { return this.path || joinPath(this.draft?.folder ?? '', boardName + boardSuffix); }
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

  /** Change several items as one undo step. */
  replace(items: readonly BoardItem[]) {
    this.remember();
    this.items = items;
    this.changed();
  }

  /** Remember how an embed looks. Only one never drawn before is worth a save; merely opening a board shouldn't change its file. */
  embedShown(source: string, preview: EmbedPreview) {
    const first = !this.previews.has(source);
    this.previews.set(source, preview);
    if (first && this.items.some(item => item.type === 'text' && textLines(item).some(line => line.embed === source))) this.changed();
  }

  /** Typing in one text box is a single undo step. */
  type(item: BoardText) {
    if (this.typing !== item.id) { this.remember(); this.typing = item.id; }
    this.items = this.items.some(old => old.id === item.id) ? this.items.map(old => old.id === item.id ? item : old) : [...this.items, item];
    this.changed();
  }

  /** Drop text boxes left empty. Blank text is never written to disk, so this needs no save. */
  stopTyping() {
    const id = this.typing;
    this.typing = undefined;
    if (!this.items.some(isBlank)) return;
    const before = this.past.at(-1);
    // A box that never held anything leaves no undo step either.
    if (id && before && !before.some(item => item.id === id) && this.items.some(item => item.id === id && isBlank(item))) {
      this.items = before;
      this.past = this.past.slice(0, -1);
    }
    this.items = this.items.filter(item => !isBlank(item));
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
    const bytes = writeBoard(this.items, measureText, this.previews);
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
      this.previews = readPreviews(bytes);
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
  return items && new BoardSession(root, path, modifiedMs, revision, items, undefined, readPreviews(bytes));
}
