import { boardName, boardSuffix, codeScale, followAnchors, isBlank, previewKey, readBoard, readPreviews, writeBoard, type BoardItem, type BoardText, type EmbedPreview, type MeasureText } from './board';
import { FileSession } from './file-session.svelte';
import { changeLinks, textLines } from './board-text';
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

/** Which link targets differ between two versions of a board, or nothing if anything else does. */
function renamedLinks(before: readonly BoardItem[], after: readonly BoardItem[]) {
  const read = (items: readonly BoardItem[]) => {
    const targets: [string, string][] = [];
    const rest = items.map(item => item.type !== 'text' ? item : { ...item, text: changeLinks(item.text, (target, wiki) => {
      targets.push([String(wiki), target]);
      return '-';
    }) });
    return { targets, rest: JSON.stringify(rest) };
  };
  // Saving rounds positions, so compare what would be saved.
  const old = read(readBoard(writeBoard(before)) ?? []), next = read(after);
  if (old.rest !== next.rest || old.targets.length !== next.targets.length) return;
  return new Map(old.targets.flatMap(([wiki, target], i): [string, string][] => target === next.targets[i][1] ? [] : [[`${wiki} ${target}`, next.targets[i][1]]]));
}

/** A board has no file until something is drawn or typed on it. */
export class BoardSession extends FileSession {
  items = $state.raw<readonly BoardItem[]>([]);
  /** The board point at the top left of the pane, and the magnification. */
  view = $state.raw({ x: 0, y: 0, zoom: 1 });
  /** Whether the board has been shown. The first showing fits everything; later ones keep the view. */
  shown = false;
  private past = $state.raw<(readonly BoardItem[])[]>([]);
  private future = $state.raw<(readonly BoardItem[])[]>([]);
  previews = $state.raw<Map<string, EmbedPreview>>(new Map());
  private typing?: string;
  /** What the last undo step came from, if more of it may follow. */
  private gesture?: object;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(root: string, path: string, modifiedMs: number, revision: string, items: readonly BoardItem[],
    private readonly draft?: { folder: string; created: (path: string) => void }, previews = new Map<string, EmbedPreview>()) {
    super(root, path, modifiedMs, revision);
    this.items = items;
    this.previews = previews;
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

  /** Keep attached lines on the edges of what they are attached to. */
  private follow(items: readonly BoardItem[]) {
    // Text emptied for a moment keeps its lines until typing stops.
    if (items.some(item => item.id === this.typing && isBlank(item))) return items;
    return followAnchors(items, measureText, this.previews);
  }

  private remember() {
    this.past = [...this.past.slice(-199), this.items];
    this.future = [];
    this.gesture = undefined;
  }

  add(item: BoardItem) {
    this.remember();
    this.items = [...this.items, item];
    this.changed();
  }

  /** Change several items as one undo step, along with earlier changes from the same gesture. */
  replace(items: readonly BoardItem[], gesture?: object) {
    if (!gesture || gesture !== this.gesture) this.remember();
    this.gesture = gesture;
    // A resize leaves a size for every step of the way.
    if ([...this.previews.values()].some(({ rough }) => rough)) {
      const used = new Set(items.flatMap(item => item.type === 'text' ? textLines(item).flatMap(line => line.embed === undefined ? [] : [previewKey(line, item)]) : []));
      this.previews = new Map([...this.previews].filter(([key, { rough }]) => !rough || used.has(key)));
    }
    this.items = this.follow(items);
    this.changed();
  }

  /** Add several items as one undo step, along with how their embeds look. */
  insert(items: readonly BoardItem[], previews: ReadonlyMap<string, EmbedPreview>) {
    this.previews = new Map([...previews, ...this.previews]);
    this.replace([...this.items, ...items]);
  }

  /** Some of the board's items, or all of them, as the contents of a file. */
  encode(items = this.items) {
    return writeBoard(items, measureText, new Map([...this.previews].filter(([, { rough }]) => !rough)));
  }

  /** Note the size of an embed at once, since its picture takes a moment. */
  embedSized(key: string, width: number, height: number) {
    const known = this.previews.get(key);
    if (known && (!known.rough || known.width === width && known.height === height)) return;
    this.previews = new Map(this.previews).set(key, { width, height, svg: '', stale: true, rough: true });
  }

  /** Remember how an embed looks. Only one never drawn before, or drawn by an older version, is worth a save; merely opening a board shouldn't change its file. */
  embedShown(key: string, preview: EmbedPreview) {
    const known = this.previews.get(key), first = !known || known.stale;
    this.previews = new Map(this.previews).set(key, preview);
    this.items = this.follow(this.items);
    if (first && this.items.some(item => item.type === 'text' && textLines(item).some(line => line.embed !== undefined && previewKey(line, item) === key))) this.changed();
  }

  /** Typing in one text box is a single undo step. */
  type(item: BoardText) {
    if (this.typing !== item.id) { this.remember(); this.typing = item.id; }
    const items = this.items.some(old => old.id === item.id) ? this.items.map(old => old.id === item.id ? item : old) : [...this.items, item];
    this.items = this.follow(items);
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
    this.items = this.follow(this.items.filter(item => !isBlank(item)));
  }

  undo() {
    const items = this.past.at(-1);
    if (!items) return;
    this.gesture = undefined;
    this.past = this.past.slice(0, -1);
    this.future = [...this.future, this.items];
    this.items = this.follow(items);
    this.changed();
  }

  redo() {
    const items = this.future.at(-1);
    if (!items) return;
    this.gesture = undefined;
    this.future = this.future.slice(0, -1);
    this.past = [...this.past, this.items];
    this.items = this.follow(items);
    this.changed();
  }

  /** Keep undo and redo working after a linked file is renamed: older states must point at its new name too. */
  relink(change: (target: string, wiki: boolean) => string | undefined) {
    const known = new Map<BoardItem, BoardItem>();
    const update = (item: BoardItem) => {
      let next = known.get(item);
      if (!next) {
        const text = item.type === 'text' ? changeLinks(item.text, change) : '';
        known.set(item, next = item.type === 'text' && text !== item.text ? { ...item, text } : item);
      }
      return next;
    };
    this.past = this.past.map(items => items.map(update));
    this.future = this.future.map(items => items.map(update));
  }

  protected async write() {
    const bytes = this.encode();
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
      const renamed = discard ? undefined : renamedLinks(this.items, items);
      clearTimeout(this.timer);
      this.typing = undefined;
      this.previews = readPreviews(bytes);
      this.items = this.follow(items);
      this.revision = revision;
      if (renamed) this.relink((target, wiki) => renamed.get(`${wiki} ${target}`));
      else this.past = this.future = [];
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
