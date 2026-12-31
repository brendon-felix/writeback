<script lang="ts">
  import { closeCompletion, completionStatus, type CompletionSource } from '@codemirror/autocomplete';
  import { EditorView } from '@codemirror/view';
  import { flushSync, onDestroy, onMount, untrack } from 'svelte';
  import { Minus, Plus } from 'lucide-svelte';
  import { boardBounds, colorStyle, copyItems, followAnchors, frameCorners, handleScales, isBlank, isDrawn, itemBounds, itemFrame, itemInside, itemTouches, keepCorner, limitScale, lineHeight, middle, moveItem, moveItems, previewKey, resizeItem, resizeKind, resizeRotated, resizeText, rotateItems, rotatePoint, rotationOf, shapeMarks, shapeOutline, shapePath, sidePad, strokePath, textBounds, textPad, textSize, textOffset, tipRadius, type Anchor, type BoardColor, type BoardItem, type BoardLine, type BoardPoint, type BoardShape, type BoardStroke, type BoardText, type Bounds, type EmbedPreview, type Point, type Pattern } from './board';
  import { boardMime, copiedBoard, copyBoard, type BoardCopy } from './board-clipboard';
  import { embedHost, scrollers, type BoardEmbeds } from './board-embeds';
  import { Eraser, eraserEdge, eraserRadius, type Erasure } from './board-erase';
  import { gridDots, gridLines, gridStep, snapLine, snapRotation, snapToGrid } from './board-grid';
  import { boardInput } from './board-input';
  import { alignBox, alignEdge, alignScale, findGuides, type Guide, type GuideTarget } from './board-guides';
  import { anchorPoint, headPath, lineMiddles, linePath, nearestAnchor } from './board-lines';
  import { isArrow, menuGroups, selectionMenu as itemMenu, type BoardMenu } from './board-menu';
  import { boardShortcut, type BoardShortcut } from './board-shortcuts';
  import { tip, tooltips } from './board-tooltip';
  import { loadOptions, saveOptions, thicknesses, type BoardOptions, type BoardTool } from './board-options';
  import { embedKind, embedPicture, embedTarget, styleClass, textLines, textRows, type TextLine, type TextLink, type TextRun } from './board-text';
  import { Ink, TabletPen, type InkSample, type PenContact } from './pen-ink';
  import { desktop } from './native';
  import { taskAppearance } from './tasks';
  import { measureText, type BoardSession } from './board-session.svelte';
  import BoardTools from './BoardTools.svelte';

  let { session, mod, embeds, completion, onMenu, onInsertEmbed, onInsertTemplate, onSaveTemplate, rebase, hasTemplates = false }: { session: BoardSession; mod: string; embeds: BoardEmbeds; completion?: CompletionSource;
    onMenu?: (event: MouseEvent | KeyboardEvent, items: BoardMenu, returnTo?: HTMLElement) => void; onInsertEmbed?: () => void;
    /** `at` is where the middle of the template should go. */ onInsertTemplate?: (at: Point) => void;
    /** Given the selected items, or nothing for the whole board. */ onSaveTemplate?: (selection?: ReadonlySet<string>) => void;
    /** Keep links right on items from a board at another path. */ rebase?: (items: readonly BoardItem[], from: string) => BoardItem[]; hasTemplates?: boolean } = $props();
  const rotateStem = 26, toolbarSpace = 80, dragDistance = 3, minZoom = .1, maxZoom = 4;
  let pane: HTMLDivElement;
  let input: ReturnType<typeof boardInput> | undefined;
  // One text editor is always focused, for shortcuts and paste. It takes typing
  // only while text is being edited or `placed` has put a caret on the board.
  let editing = $state<string>();
  let placed = $state(false);
  let spot = $state.raw<{ x: number; y: number }>();
  let live = $state.raw<BoardItem>();
  let ink = new Ink(false, 1);
  const tablet = new TabletPen();
  /** The newest reading of the stroke being drawn, and when it came. */
  let heard: { sample: InkSample; at: number } | undefined;
  let holding = 0;
  type Handle = { type: 'resize'; x: number; y: number } | { type: 'rotate' } | { type: 'node' | 'middle'; index: number };
  type End = { point: Point; anchor?: Anchor };
  let press: { id: number; x: number; y: number; first?: InkSample; contact?: PenContact; text?: string; offset?: number; link?: TextLink; task?: number; mode?: 'move' | 'marquee' | 'erase' | 'handle'; hit?: string; add?: boolean; before?: ReadonlySet<string>; moved?: boolean;
    handle?: Handle; frame?: Bounds; below?: boolean; eraser?: Eraser; last?: { at: Point; keys: Keys & { shiftKey: boolean } }; start?: End; items?: readonly BoardItem[];
    /** What a drag can line up with, and the box around what it moves. */ targets?: GuideTarget[]; box?: Bounds } | undefined;

  let toolbar = $state<ReturnType<typeof BoardTools>>();
  let options = $state.raw(loadOptions());
  let tool = $state<BoardTool>('select');
  /** The tool to stay with after each item it places, rather than going back to selecting. */
  let keptTool = $state<BoardTool>();
  const kept = $derived(tool === keptTool);
  let color = $state<BoardColor>('ink');
  let chosen = $state.raw<ReadonlySet<string>>(new Set());
  let erased = $state.raw<ReadonlyMap<string, Erasure>>(new Map());
  let marquee = $state.raw<Bounds>();
  let shift = $state.raw({ x: 0, y: 0 });
  /** The items as a drag would leave them. Moved ink and text stay put here and are drawn shifted, which is much faster. */
  let dragged = $state.raw<readonly BoardItem[]>();
  let activeNode = $state.raw<{ id: string; index: number }>();
  /** The item a line's end is near, and where it would attach if it is near enough. */
  let hover = $state.raw<{ id: string; point?: Point }>();
  let guides = $state.raw<readonly Guide[]>([]);
  let cursor = $state<string>();
  /** The handle under the pointer. */
  let near = $state<string>();
  /** A rotation under way: how far it has gone, where the pointer is, and the frame it began with. */
  let turning = $state.raw<{ by: number; angle: number; at: Point; frame: Bounds; below: boolean }>();
  let ring: HTMLDivElement;
  let over = $state(false), rubbing = $state(false);
  let width = $state(0), height = $state(0);
  /** How much of the top lies under the titlebar. */
  let covered = $state(0);
  const shown = $derived(dragged ?? session.items);
  const selected = $derived(shown.filter(item => chosen.has(item.id)));
  const line = $derived(selected.length === 1 && selected[0].type === 'line' ? selected[0] : undefined);
  const hasEmbed = (item: BoardItem) => item.type === 'text' && textLines(item).some(line => line.embed && !line.rich);
  const shifted = (item: BoardItem) => (item.type === 'stroke' || item.type === 'text') && chosen.has(item.id) ? shift : { x: 0, y: 0 };
  // Measuring text is slow, so keep each frame until an item or an embed changes.
  const frames = $derived.by(() => { void session.previews; return new WeakMap<BoardItem, Bounds>(); });
  function frameOf(item: BoardItem) {
    let box = frames.get(item);
    if (!box) frames.set(item, box = itemFrame(item, measureText, session.previews));
    return box;
  }
  /** The upright box around an item. */
  const boxOf = (item: BoardItem) => rotationOf(item) ? itemBounds(item, measureText, session.previews) : frameOf(item);
  function around(boxes: readonly Bounds[]): Bounds {
    const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
    return { x, y, width: Math.max(...boxes.map(box => box.x + box.width)) - x, height: Math.max(...boxes.map(box => box.y + box.height)) - y };
  }
  const ownAngle = $derived(selected.length === 1 && (selected[0].type === 'text' || selected[0].type === 'shape'));
  const frame = $derived.by(() => {
    if (!selected.length || line) return;
    // Ink and groups have no angle of their own, so their frame turns only for as long as they do.
    if (turning && !ownAngle) return turning.frame;
    const boxes = selected.map(item => { const box = selected.length > 1 && rotationOf(item) ? itemBounds(item, measureText, session.previews) : frameOf(item), by = shifted(item); return { ...box, x: box.x + by.x, y: box.y + by.y }; });
    return around(boxes);
  });
  /** How far the frame is turned about its middle. A group's frame is always upright. */
  const frameRotation = $derived(ownAngle ? rotationOf(selected[0]) : turning?.by ?? 0);
  /** Turn a box on screen about its middle. */
  const spun = (box: Bounds, degrees: number) => degrees ? `rotate(${degrees} ${middle(box).x} ${middle(box).y})` : undefined;
  /** A box as the overlay draws it: in pixels on screen, with room to spare around it. */
  function onScreen({ x, y, width, height }: Bounds, room = 0): Bounds {
    const { view } = session;
    return { x: (x - view.x) * view.zoom - room, y: (y - view.y) * view.zoom - room, width: width * view.zoom + room * 2, height: height * view.zoom + room * 2 };
  }
  /** What can be dragged on the selection: a line's nodes and middles, or the edges and corners of anything else. */
  const handles = $derived.by((): (Handle & { at: Point })[] => {
    if (line) return [...lineMiddles(line).map((at, index) => ({ type: 'middle' as const, index, at })), ...line.nodes.map((at, index) => ({ type: 'node' as const, index, at }))];
    // An embed's size isn't known until it is drawn.
    if (!frame || selected.some(item => item.type === 'text' && !isDrawn(item, session.previews))) return [];
    const kinds = selected.map(item => item.type === 'text' ? resizeKind(item) : 'shape'), only = kinds.length === 1 ? kinds[0] : undefined;
    // Text has its corner handles right on its corners, so they meet the grid when it does. Its side handles keep clear of the letters.
    const { zoom } = session.view, gap = (x: number, y: number) => only === 'text' && x && y ? 0 : 6 / zoom;
    const turned = (at: Point) => rotatePoint(at, middle(frame), frameRotation);
    // The rotate handle goes under the frame when there is no room above it.
    const stem = (way: number) => turned({ x: frame.x + frame.width / 2, y: (way < 0 ? frame.y : frame.y + frame.height) + way * rotateStem / zoom });
    const above = stem(-1), below = stem(1), fits = ({ y }: Point) => (y - session.view.y) * zoom > covered + 14 && (y - session.view.y) * zoom < height - 14;
    const under = turning ? turning.below : !fits(above) && fits(below);
    const rotate = { type: 'rotate' as const, at: under ? below : above };
    if (kinds.every(kind => kind === 'fixed')) return [rotate];
    return [rotate, ...[-1, 0, 1].flatMap(y => [-1, 0, 1].map(x => ({ type: 'resize' as const, x, y, at: {
      x: frame.x + frame.width * (x + 1) / 2 + x * gap(x, y), y: frame.y + frame.height * (y + 1) / 2 + y * gap(x, y) } })))
      // Text is as tall as its rows, and a sound player as tall as its controls.
      .filter(({ x, y }) => x && y ? only !== 'bar' : x ? only === 'text' || only === 'bar' || frame.height * zoom > 36 : y && only !== 'text' && only !== 'bar' && frame.width * zoom > 36)
      .map(handle => ({ ...handle, at: turned(handle.at) }))];
  });
  /** The toolbar describes what is selected, or else what comes next. */
  const current = $derived.by((): BoardOptions => {
    const inked = selected.find(item => item.type !== 'text'), shapes = selected.filter(item => item.type === 'shape'), lines = selected.filter(item => item.type === 'line');
    // A toggle is on only if it is for all of them, so using it on a mixed group turns the rest on.
    return { ...options, ...(inked ? { size: inked.size, pattern: inked.pattern ?? 'solid' } : {}), ...(shapes.length ? { shape: shapes[0].kind, filled: shapes.every(item => item.filled) } : {}),
      ...(lines.length ? { route: lines[0].route, tail: lines.every(item => item.tail), head: lines.every(item => item.head) } : {}) } as BoardOptions;
  });
  /** A line is an arrow while either end has one, so there is no arrow without any. */
  const arrow = $derived.by(() => {
    const lines = selected.filter(item => item.type === 'line');
    return lines.length ? lines.some(isArrow) : options.head || options.tail;
  });
  /** Options that differ within the selection. */
  const mixed = $derived.by((): ReadonlySet<string> => {
    const values = new Map<string, Set<unknown>>();
    const add = (name: string, value: unknown) => values.set(name, (values.get(name) ?? new Set()).add(value));
    for (const item of selected) {
      add('color', item.color);
      if (item.type !== 'text') { add('size', item.size); add('pattern', item.pattern ?? 'solid'); }
      if (item.type === 'shape') { add('shape', item.kind); add('filled', item.filled); }
      if (item.type === 'line') { add('route', item.route); add('tail', item.tail); add('head', item.head); }
    }
    return new Set([...values].filter(([, found]) => found.size > 1).map(([name]) => name));
  });
  /** The menu for a selection of one kind. It keeps out of the way of drags. */
  const selectionMenu = $derived.by(() => {
    const type = selected[0]?.type;
    if (!type || dragged || marquee || selected.some(item => item.type !== type) || selected.every(hasEmbed)) return;
    return ({ line: 'line', shape: 'shape', stroke: 'style', text: 'style' } as const)[type];
  });
  const grid = $derived(options.grid ? (options.gridStyle === 'dots' ? gridDots : gridLines)(session.view, width, height, options.gridKind) : undefined);

  /** Whether anything shows through the titlebar, which then turns to glass. The grid always does. */
  const underlaps = $derived.by(() => {
    if (!covered) return false;
    if (options.grid) return true;
    return (live ? [...shown, live] : shown).some(item => {
      if (isBlank(item)) return false;
      const box = boxOf(item), by = shifted(item);
      const { x, y, width: across, height: down } = onScreen({ ...box, x: box.x + by.x, y: box.y + by.y }, item.type === 'text' ? 0 : item.size / 2 * session.view.zoom);
      return y < covered && y + down > 0 && x < width && x + across > 0;
    });
  });

  const edited = $derived(session.items.find((item): item is BoardText => item.id === editing && item.type === 'text'));

  type Keys = { metaKey: boolean; ctrlKey: boolean };
  const primaryKey = (event: Keys) => mod === '⌘' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  /** The grid to snap to, shown or not, unless snapping is off or the key that ignores it is held. */
  const snapping = (event?: Keys) => options.snap && !(event && primaryKey(event)) ? { kind: options.gridKind, step: gridStep(session.view.zoom) } : undefined;
  function onGrid(at: Point, event?: Keys): Point {
    const grid = snapping(event);
    return grid ? snapToGrid(at, grid.kind, grid.step) : at;
  }
  /** Where new content goes. */
  const place = $derived(onGrid({ x: spot?.x ?? session.view.x + 80 / session.view.zoom, y: (spot?.y ?? session.view.y + (covered + 80) / session.view.zoom) - textSize * lineHeight / 2 }));
  // It is the frame of new text that meets the grid, as when text is dragged.
  const caret = $derived(edited ?? { x: place.x + (snapping() ? textSize * sidePad : 0), y: place.y });
  /** The shortest moves right and down that stay on the grid. */
  function nudge() {
    const grid = snapping();
    return !grid ? { x: 1, y: 1 } : grid.kind === 'square' ? { x: grid.step, y: grid.step } : { x: grid.step * Math.sqrt(3), y: grid.step };
  }

  export function focus() { input?.view.focus(); }

  function boardPoint(event: { clientX: number; clientY: number }) {
    const rect = pane.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / session.view.zoom + session.view.x, y: (event.clientY - rect.top) / session.view.zoom + session.view.y };
  }

  /** The text as it was when its editing began. */
  let before: BoardText | undefined;

  function finish() {
    let item = edited;
    // Rotated text turns about its middle, which moves as it grows, so hold on to its corner instead.
    if (item?.rotation && before?.id === item.id && before.text !== item.text && !isBlank(item)) {
      item = keepCorner(before, item, measureText, session.previews);
      session.type(item);
    }
    before = undefined;
    // The text tool writes one text at a time, unless it is kept on.
    if (tool === 'text' && !kept && (editing || placed)) tool = 'select';
    editing = undefined;
    placed = false;
    input?.load('');
    // Typing again without moving the pointer continues on the next line.
    if (item && !isBlank(item)) {
      const box = textBounds(item, measureText, session.previews), bottom = box.y + box.height, step = snapping()?.step;
      spot = { x: step ? box.x : item.x, y: (step ? Math.ceil(bottom / step - 1e-6) * step : bottom) + textSize * lineHeight / 2 };
    }
    session.stopTyping();
  }

  function typed(text: string) {
    if (edited) session.type({ ...edited, text });
    else if (text) {
      if (tool !== 'text') tool = 'select';
      chosen = new Set();
      editing = crypto.randomUUID();
      session.type({ id: editing, type: 'text', color, size: textSize, x: caret.x, y: caret.y, text });
    }
  }

  function editText(id: string, at: { x: number; y: number }, offset?: number) {
    const item = session.items.find(item => item.id === id);
    if (item?.type !== 'text') return;
    // Set the anchor on the formatted text, before its syntax appears and shifts it. Rotated text is upright while it is edited.
    const own = rotatePoint(at, middle(frameOf(item)), -rotationOf(item));
    input?.load(item.text, offset ?? textOffset(item, own.x, own.y, measureText, session.previews));
    editing = id;
    before = item;
    flushSync();
    focus();
  }

  /** Put a caret on an empty part of the board, ready to type. */
  function placeText(at: Point) {
    finish();
    if (tool !== 'text') tool = 'select';
    chosen = new Set();
    spot = at;
    placed = true;
    focus();
  }

  function blurred() {
    // Switching to another app keeps unfinished text open, but not an empty box.
    if (document.hasFocus() || !edited || isBlank(edited)) finish();
  }

  /** Whether a point or sweep meets an item's drawn lines. A shape's fill doesn't count. */
  const touches = (item: BoardItem, from: Point, to: Point, reach: number) => itemTouches(item.type === 'shape' && item.filled ? { ...item, filled: false } : item, from, to, reach / session.view.zoom);

  /** The topmost item at a point. Ink lies over text, and text over the inside of a filled shape. */
  function itemAt(at: Point, target?: Element) {
    return session.items.filter(item => touches(item, at, at, 6)).at(-1)?.id
      ?? target?.closest<HTMLElement>('[data-board-text]')?.dataset.boardText
      ?? session.items.filter(item => item.type === 'shape' && itemTouches(item, at, at, 0)).at(-1)?.id;
  }

  function handleAt(at: Point, touch = false) {
    const { zoom } = session.view, reach = (touch ? 18 : 8) / zoom;
    // Inside the frame only the handle itself counts, so small text can still be moved and edited.
    const own = frame && rotatePoint(at, middle(frame), -frameRotation);
    const inside = frame && own && own.x > frame.x && own.x < frame.x + frame.width && own.y > frame.y && own.y < frame.y + frame.height;
    const near = handles.map(handle => ({ handle, distance: Math.hypot(handle.at.x - at.x, handle.at.y - at.y) - (handle.type === 'node' ? reach / 4 : handle.type === 'rotate' ? 6 / zoom : 0) }));
    return near.filter(({ handle, distance }) => distance <= (inside && handle.type === 'resize' ? 4 / zoom : reach)).sort((a, b) => a.distance - b.distance)[0]?.handle;
  }

  /** The edge a line's end would attach to: any close by, or that of the text or filled shape under the pointer. It is shown, as is an item a little further off. */
  function attachAt(at: Point, event: Keys, except?: string): End | undefined {
    hover = undefined;
    if (primaryKey(event)) return;
    const { zoom } = session.view;
    let best: End | undefined, closest = Infinity, beside: string | undefined, nearest = Infinity;
    for (const item of session.items) {
      if (item.id === except || item.type !== 'shape' && item.type !== 'text' || isBlank(item)) continue;
      const box = frameOf(item), turn = rotationOf(item), own = rotatePoint(at, middle(box), -turn);
      const { side, at: along, point, distance } = nearestAnchor(box, item.type === 'shape' ? item.kind : 'rectangle', at, 10 / zoom, turn);
      const within = own.x >= box.x && own.x <= box.x + box.width && own.y >= box.y && own.y <= box.y + box.height;
      const inside = (item.type === 'text' || item.filled) && within;
      if (distance <= nearest && (within || distance <= 28 / zoom)) { beside = item.id; nearest = distance; }
      if (distance <= closest && (inside || distance <= 12 / zoom)) { best = { point, anchor: { id: item.id, side, at: along, ...(turn ? { turn } : {}) } }; closest = distance; }
    }
    const id = best?.anchor?.id ?? beside;
    if (id) hover = { id, point: best?.point };
    return best;
  }

  /** The outline of a shape, or the frame of text or an embed, as points on screen. */
  function edgesOf(item: BoardItem) {
    const points = item.type === 'shape' ? shapeOutline(item) : frameCorners(frameOf(item), rotationOf(item));
    return points.map(({ x, y }) => `${(x - session.view.x) * session.view.zoom},${(y - session.view.y) * session.view.zoom}`).join(' ');
  }
  /** The middles of an item's sides, which pull on the ends of lines. */
  const anchorsOf = (item: BoardItem) => (['top', 'right', 'bottom', 'left'] as const)
    .map(side => onScreen({ ...anchorPoint(frameOf(item), item.type === 'shape' ? item.kind : 'rectangle', { side, at: .5 }, rotationOf(item)), width: 0, height: 0 }));

  /** What a drag can line up with: shapes, text and embeds in view that it doesn't move. */
  function guideTargets(event: Keys): GuideTarget[] {
    if (!options.guides || primaryKey(event)) return [];
    press!.targets ??= session.items.filter(item => (item.type === 'shape' || item.type === 'text') && !chosen.has(item.id) && !isBlank(item)).map(item => ({ id: item.id, box: boxOf(item) }));
    const { x, y, zoom } = session.view, right = x + width / zoom, bottom = y + height / zoom, top = y + covered / zoom;
    return press!.targets.filter(({ box }) => box.x <= right && box.x + box.width >= x && box.y <= bottom && box.y + box.height >= top);
  }
  /** How far guides pull. The grid, if it is on, decides instead, and guides only show what it lines up. */
  const guideReach = (event: Keys) => snapping(event) ? 0 : 6 / session.view.zoom;

  /** Where a line's end lands when it isn't attached. Only straight lines keep to an angle. */
  function lineEnd(start: Point, at: Point, event: Keys, straight: boolean) {
    return straight && !primaryKey(event) ? snapLine(start, at, options.snapAngle, snapping(event)) : onGrid(at, event);
  }

  function surround(a: { x: number; y: number }, b: { x: number; y: number }) {
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
    marquee = box;
    // Text is measured on screen, since embeds size themselves.
    const texts = new Set([...pane.querySelectorAll<HTMLElement>('[data-board-text]')].filter(node => {
      const rect = node.getBoundingClientRect(), start = boardPoint({ clientX: rect.left, clientY: rect.top }), end = boardPoint({ clientX: rect.right, clientY: rect.bottom });
      return start.x <= box.x + box.width && end.x >= box.x && start.y <= box.y + box.height && end.y >= box.y;
    }).map(node => node.dataset.boardText));
    chosen = new Set([...press?.before ?? [], ...session.items.filter(item => item.type === 'text' ? texts.has(item.id) : itemInside(item, box)).map(item => item.id)]);
  }

  function erase(from: { x: number; y: number }, to: { x: number; y: number }) {
    if (!press?.eraser) return;
    press.eraser.sweep(from, to, eraserRadius(options.size) / session.view.zoom, eraserEdge / session.view.zoom);
    erased = press.eraser.erased;
  }

  /** Switch tools. Choosing the one in use again leaves it kept on, if it was. */
  function chooseTool(next: BoardTool, keep = kept && next === tool) {
    finish();
    tool = next;
    keptTool = keep ? next : undefined;
    hover = cursor = undefined;
    if (next !== 'select') chosen = new Set();
    focus();
  }

  /** Colour whatever is being edited or is selected, and everything drawn or typed next. */
  function chooseColor(next: BoardColor) {
    color = next;
    if (edited) { if (edited.color !== next) session.type({ ...edited, color: next }); }
    else if (selected.length) { if (selected.some(item => item.color !== next)) change(item => ({ ...item, color: next })); }
    else if (tool === 'erase') tool = 'draw';
    focus();
  }

  /** Change an option for what comes next, and for anything selected that it describes. Changes in one gesture are one undo step. */
  function chooseOption(patch: Partial<BoardOptions>, gesture?: object) {
    options = { ...options, ...patch };
    saveOptions(options);
    const { size, shape, filled, route, tail, head, pattern } = patch;
    // Solid ink has no `pattern` at all, so making it solid is a change to nothing.
    const changes = (item: BoardItem): object => ({ ...(item.type === 'text' || !pattern ? {} : { pattern: pattern === 'solid' ? undefined : pattern }), ...Object.fromEntries(Object.entries({
      ...(item.type === 'text' ? {} : { size }), ...(item.type === 'shape' ? { kind: shape, filled } : {}), ...(item.type === 'line' ? { route, tail, head } : {}),
    }).filter(([, value]) => value !== undefined)) });
    const applies = selected.flatMap(item => Object.entries(changes(item)).map(([name, value]) => item[name as keyof BoardItem] !== value));
    if (applies.length) { if (applies.includes(true)) change(item => ({ ...item, ...changes(item) }) as BoardItem, gesture); }
    // A slider keeps the focus while it is dragged or used from the keyboard.
    if (!patch.size) focus();
  }

  /** Whether a key asks for just what is in use already. Pressing it again keeps that on. */
  function inUse(shortcut: BoardShortcut) {
    if (shortcut === 'rectangle' || shortcut === 'ellipse') return tool === 'shape' && options.shape === shortcut;
    if (shortcut === 'line' || shortcut === 'arrow') return tool === 'line' && (options.head || options.tail) === (shortcut === 'arrow');
    return (shortcut === 'text' || shortcut === 'shape') && tool === shortcut;
  }

  /** Use a tool or another shortcut. Tools start something new; the menus change what is selected. */
  function useShortcut(shortcut: BoardShortcut, keep?: true) {
    if (typeof shortcut === 'object') { chooseColor(shortcut.color); return; }
    if (shortcut === 'fit') { zoomToFit(); return; }
    if (shortcut === 'template') { insertTemplate(); return; }
    if (shortcut === 'save-template') { saveTemplate(selected.length > 0); return; }
    if (shortcut === 'thinner' || shortcut === 'thicker') {
      const { size } = current;
      const next = shortcut === 'thicker' ? thicknesses.find(step => step > size) : thicknesses.filter(step => step < size).at(-1);
      if (next) chooseOption({ size: next });
      return;
    }
    chooseTool(shortcut === 'arrow' ? 'line' : shortcut === 'rectangle' || shortcut === 'ellipse' ? 'shape' : shortcut, keep);
    if (shortcut === 'line') chooseOption({ head: false, tail: false });
    else if (shortcut === 'arrow') { if (!options.head && !options.tail) chooseOption({ head: true }); }
    else if (shortcut === 'rectangle' || shortcut === 'ellipse') chooseOption({ shape: shortcut });
  }

  /** Change the magnification, keeping one point on screen still: the pointer, or the middle of the board. */
  function zoomTo(next: number, client?: { clientX: number; clientY: number }) {
    if (press) return;
    const rect = pane.getBoundingClientRect();
    const { x, y, zoom: old } = session.view;
    const zoom = Math.min(maxZoom, Math.max(minZoom, next));
    const left = client ? client.clientX - rect.left : rect.width / 2, top = client ? client.clientY - rect.top : (covered + rect.height) / 2;
    const still = { x: x + left / old, y: y + top / old };
    session.view = { x: still.x - left / zoom, y: still.y - top / zoom, zoom };
    // The pointer didn't move, so it is now over another part of the board.
    if (spot && !placed && !editing) spot = { x: still.x + (spot.x - still.x) * old / zoom, y: still.y + (spot.y - still.y) * old / zoom };
  }

  const zoomSteps = [.1, .25, .5, .75, 1, 1.25, 1.5, 2, 3, 4];
  function zoomStep(up: boolean) {
    const { zoom } = session.view;
    zoomTo((up ? zoomSteps.find(step => step > zoom + .01) : zoomSteps.filter(step => step < zoom - .01).at(-1)) ?? zoom);
  }

  /** Show everything, without enlarging small boards. */
  function zoomToFit() {
    const bounds = boardBounds(session.items, measureText, session.previews);
    if (press || !bounds) return;
    const { width, height } = pane.getBoundingClientRect();
    const zoom = Math.max(minZoom, Math.min(1, (width - 80) / bounds.width, (height - covered - 160) / bounds.height));
    session.view = { x: bounds.x + bounds.width / 2 - width / 2 / zoom, y: bounds.y + bounds.height / 2 - (covered + height - 40) / 2 / zoom, zoom };
    if (!placed && !editing) spot = undefined;
  }

  const viewCentre = (): Point => ({ x: session.view.x + width / 2 / session.view.zoom, y: session.view.y + (covered + height - toolbarSpace) / 2 / session.view.zoom });

  /** Where a template goes unless a place was chosen: around the pointer, or in the middle of what is showing. */
  export const templatePoint = () => spot ?? viewCentre();

  function insertTemplate(at = templatePoint()) {
    finish();
    onInsertTemplate?.(at);
  }

  function saveTemplate(selection: boolean) {
    finish();
    if (selection ? selected.length : session.items.length) onSaveTemplate?.(selection ? chosen : undefined);
  }

  /** Bring a part of the board into view, moving and zooming out no more than that takes. */
  function show(box: Bounds) {
    const edge = 24, top = covered + edge, across = width - edge * 2, down = height - toolbarSpace - top;
    if (across <= 0 || down <= 0) return;
    const { view } = session, zoom = Math.max(minZoom, Math.min(view.zoom, across / box.width, down / box.height));
    if (zoom < view.zoom) {
      session.view = { x: box.x + box.width / 2 - width / 2 / zoom, y: box.y + box.height / 2 - (top + down / 2) / zoom, zoom };
      return;
    }
    const place = (start: number, from: number, length: number, room: number, edge: number) => Math.min(from - edge / zoom, Math.max(start, from + length - (edge + room) / zoom));
    session.view = { x: place(view.x, box.x, box.width, across, edge), y: place(view.y, box.y, box.height, down, top), zoom };
  }

  /** Add copies of items around a point, and select them so they can be moved and resized together. */
  export function insertItems(items: readonly BoardItem[], previews: ReadonlyMap<string, EmbedPreview>, at: Point, reveal = true) {
    const bounds = boardBounds(items, measureText, new Map(previews));
    if (!bounds) return;
    abandon();
    finish();
    // Moving everything by whole grid steps keeps what was on the grid on it.
    const by = onGrid({ x: at.x - bounds.x - bounds.width / 2, y: at.y - bounds.y - bounds.height / 2 });
    const copies = copyItems(items, new Set(items.map(item => item.id)), by.x, by.y);
    session.insert(copies, previews);
    tool = 'select';
    activeNode = hover = cursor = undefined;
    chosen = new Set(copies.map(item => item.id));
    if (reveal) show({ ...bounds, x: bounds.x + by.x, y: bounds.y + by.y });
    // The pointer is likely over the dialog's place, so typing goes back to following it once it moves.
    spot = undefined;
    focus();
  }

  function change(edit: (item: BoardItem) => BoardItem, gesture?: object) {
    session.replace(session.items.map(item => chosen.has(item.id) ? edit(item) : item), gesture);
  }

  /** How far a copy goes from what it was copied from. */
  function copyStep(): Point {
    const grid = snapping();
    return !grid ? { x: 24, y: 24 } : grid.kind === 'square' ? nudge() : { x: nudge().x / 2, y: grid.step / 2 };
  }

  function duplicate() {
    const { x, y } = copyStep();
    const copies = copyItems(session.items, chosen, x, y);
    session.replace([...session.items, ...copies]);
    chosen = new Set(copies.map(item => item.id));
  }

  /** Copy or cut the selection from a menu, where there is no event to give the items to. */
  function copyChosen(cut: boolean) {
    void embeds.copy(copyBoard(session, selected, cut).text);
    if (cut) removeChosen();
  }

  function copyEvent(event: ClipboardEvent) {
    if (editing) return;
    // With nothing to copy, the empty input must not clear the clipboard.
    event.stopPropagation();
    if (placed || press || !selected.length) return;
    // WebKit only offers to copy without selected text if this is cancelled.
    event.preventDefault();
    if (event.type.startsWith('before') || !event.clipboardData) return;
    const cut = event.type === 'cut', { data, text } = copyBoard(session, selected, cut);
    event.clipboardData.setData(boardMime, data);
    event.clipboardData.setData('text/plain', text);
    if (cut) removeChosen();
  }

  /** How often the newest copy has been pasted, so that each goes clear of the one before. */
  let pasted = { id: '', times: 0 };

  function pasteItems(copy: BoardCopy, at?: Point) {
    const bounds = boardBounds(copy.items, measureText, copy.previews);
    if (!bounds) return;
    if (pasted.id !== copy.id) pasted = { id: copy.id, times: 0 };
    const times = pasted.times++ + (copy.cut ? 0 : 1), step = copyStep(), { view } = session;
    const items = copy.root === session.root && rebase ? rebase(copy.items, copy.path) : copy.items;
    at ??= placed ? spot : undefined;
    // Beside the original, as when duplicating, unless that is on another board or out of sight.
    const own = middle(bounds), beside = { x: own.x + step.x * times, y: own.y + step.y * times };
    const near = !at && copy.root === session.root && copy.path === session.location
      && beside.x > view.x && beside.x < view.x + width / view.zoom && beside.y > view.y + covered / view.zoom && beside.y < view.y + height / view.zoom;
    const centre = viewCentre(), again = pasted.times - 1;
    insertItems(items, copy.previews, at ?? (near ? beside : { x: centre.x + step.x * again, y: centre.y + step.y * again }), !near);
  }

  /** Paste copied items, or return false to leave the event to the text input and attachments. */
  export function paste(event: ClipboardEvent) {
    const data = event.clipboardData;
    if (!data || data.files.length) return false;
    const text = data.getData('text/plain'), own = data.getData(boardMime);
    // Text being written takes only text.
    if (editing && (text || !own)) return false;
    const copy = own || !data.getData('text/html') && !data.getData('text/uri-list') ? copiedBoard(text, own) : undefined;
    if (!copy) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!editing && !press) pasteItems(copy);
    return true;
  }

  async function pasteAt(at: Point) {
    const text = await embeds.clipboard(), copy = copiedBoard(text);
    if (!input || press) return;
    if (copy) { pasteItems(copy, at); return; }
    if (!text) return;
    placeText(at);
    input.view.dispatch(input.view.state.replaceSelection(text), { userEvent: 'input.paste' });
  }

  function removeChosen() {
    session.replace(session.items.filter(item => !chosen.has(item.id)));
    chosen = new Set();
  }

  function selectAll() {
    finish();
    tool = 'select';
    chosen = new Set(session.items.map(item => item.id));
  }

  /** Keys that act on the selection. */
  function selectionKey(event: KeyboardEvent, primary: boolean) {
    const key = event.key.toLowerCase();
    if (primary && !event.altKey && !event.shiftKey && key === 'a') {
      selectAll();
      return true;
    }
    if (key === 'escape' && !primary && (selected.length || tool !== 'select')) {
      if (selected.length) chosen = new Set(); else chooseTool('select');
      return true;
    }
    if (!selected.length) return false;
    if (primary && !event.altKey && !event.shiftKey && key === 'd') {
      duplicate();
      return true;
    }
    if (primary || event.altKey) return false;
    if (key === 'backspace' || key === 'delete') {
      if (line && activeNode?.id === line.id && removeNode(line, activeNode.index)) return true;
      removeChosen();
      return true;
    }
    const times = !event.shiftKey ? 1 : snapping() ? 4 : 10, x = nudge().x * times, y = nudge().y * times;
    const by = ({ arrowleft: [-x, 0], arrowright: [x, 0], arrowup: [0, -y], arrowdown: [0, y] } as Record<string, [number, number]>)[key];
    if (by) session.replace(moveItems(session.items, chosen, ...by));
    return !!by;
  }

  // Rendered runs, to find what a click landed on.
  const shownRun = new WeakMap<Element, TextRun>();
  function shows(node: HTMLElement, run: TextRun) {
    shownRun.set(node, run);
    return { update(next: TextRun) { shownRun.set(node, next); } };
  }

  /** Tick or clear the task whose `[ ]` starts at an offset in an item's text. */
  function toggleTask(id: string, at: number) {
    const item = session.items.find(item => item.id === id);
    if (item?.type !== 'text' || !/^\[.\]/.test(item.text.slice(at))) return;
    const text = `${item.text.slice(0, at + 1)}${/[xX]/.test(item.text[at + 1]) ? ' ' : 'x'}${item.text.slice(at + 2)}`;
    session.replace(session.items.map(old => old === item ? { ...item, text } : old));
  }

  /** Where a point in a rendered block falls in its item's text. */
  function blockOffset(block: HTMLElement, event: PointerEvent) {
    const dom = block.querySelector<HTMLElement>('.cm-editor');
    const at = dom && EditorView.findFromDOM(dom)?.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    return at === null || at === undefined ? undefined : Number(block.dataset.start) + at;
  }

  /** Take a node out of a line, which always keeps two. */
  function removeNode(from: BoardLine, index: number) {
    if (from.nodes.length <= 2 || !from.nodes[index]) return false;
    const next = { ...from, nodes: from.nodes.filter((_, i) => i !== index) };
    if (!index) delete next.from;
    if (index === from.nodes.length - 1) delete next.to;
    session.replace(session.items.map(item => item.id === from.id ? next : item));
    activeNode = undefined;
    return true;
  }

  function dragMove(at: Point, event: Keys) {
    const item = session.items.find(item => item.id === press!.hit);
    if (!item) return;
    const start = item.type === 'line' ? item.nodes[0] : frameOf(item);
    const end = onGrid({ x: start.x + at.x - press!.x, y: start.y + at.y - press!.y }, event);
    const targets = guideTargets(event), box = press!.box ??= around(session.items.filter(item => chosen.has(item.id)).map(boxOf));
    const moved = { ...box, x: box.x + end.x - start.x, y: box.y + end.y - start.y }, pull = alignBox(moved, targets, guideReach(event));
    shift = { x: end.x - start.x + pull.x, y: end.y - start.y + pull.y };
    guides = findGuides({ ...moved, x: moved.x + pull.x, y: moved.y + pull.y }, targets);
    // Nothing attaches to ink, so its many points needn't be moved until the end.
    const moving = new Set(session.items.filter(item => chosen.has(item.id) && item.type !== 'stroke').map(item => item.id));
    dragged = followAnchors(moveItems(session.items, moving, shift.x, shift.y), measureText, session.previews)
      .map((item, i) => item.type === 'text' ? session.items[i] : item);
  }

  function dragNode({ type, index }: Handle & { type: 'node' | 'middle' }, at: Point, event: Keys) {
    const old = session.items.find((item): item is BoardLine => item.type === 'line' && chosen.has(item.id));
    if (!old) return;
    const nodes = [...old.nodes], next = { ...old, nodes };
    if (type === 'middle') nodes.splice(++index, 0, at);
    const first = !index, last = index === nodes.length - 1, end = first ? 'from' : 'to';
    const attached = first || last ? attachAt(at, event, (first ? old.to : old.from)?.id) : undefined;
    // An inner node belongs to two segments, so the grid places it if there is one.
    nodes[index] = attached?.point ?? (!first && !last && snapping(event) ? onGrid(at) : lineEnd(nodes[index - 1] ?? nodes[1], at, event, old.route === 'straight'));
    if (first || last) { delete next[end]; if (attached) next[end] = attached.anchor; }
    activeNode = { id: old.id, index };
    dragged = session.items.map(item => item === old ? next : item);
  }

  function dragRotate(at: Point, event: Keys & { shiftKey: boolean }) {
    const from = press!.frame!, about = middle(from), start = ownAngle ? rotationOf(selected[0]) : 0;
    const angle = (p: Point) => Math.atan2(p.y - about.y, p.x - about.x) * 180 / Math.PI;
    let by = ((angle(at) - angle(press!)) % 360 + 540) % 360 - 180;
    if (!primaryKey(event)) by = snapRotation(start, by, options.snapAngle || event.shiftKey);
    turning = { by, angle: ownAngle ? ((start + by) % 360 + 360) % 360 : by, at, frame: from, below: press!.below! };
    dragged = followAnchors(rotateItems(session.items, chosen, by, about, measureText, session.previews), measureText, session.previews);
  }

  function dragResize({ x, y }: Handle & { type: 'resize' }, at: Point, event: Keys & { shiftKey: boolean }) {
    press!.last = { at, keys: { metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: event.shiftKey } };
    const from = press!.frame!, items = session.items.filter(item => chosen.has(item.id)), [only] = items;
    // A rotated item resizes along its own sides, which the grid doesn't follow.
    const turn = items.length === 1 ? rotationOf(only) : 0, grid = turn ? undefined : snapping(event), least = grid?.step ?? 1;
    const by = rotatePoint({ x: at.x - press!.x, y: at.y - press!.y }, { x: 0, y: 0 }, -turn);
    const reached = { x: from.x + from.width * (x + 1) / 2 + by.x, y: from.y + from.height * (y + 1) / 2 + by.y }, edge = turn ? reached : onGrid(reached, event);
    const targets = turn ? [] : guideTargets(event), pull = guideReach(event);
    const size = (way: number, start: number, length: number, edge: number) => !way ? length : Math.max(Math.min(least, length || least), way > 0 ? edge - start : start + length - edge);
    const text = items.length === 1 && only.type === 'text' ? only : undefined;
    const kind = text && resizeKind(text);
    // Pictures and text would be distorted by stretching, so they and any group they are in keep their proportions.
    const group = !text && items.some(item => item.type === 'text');
    const even = x && y && from.width && from.height && (event.shiftKey || group || kind === 'picture' || kind === 'text');
    if (!even) {
      if (x) edge.x = alignEdge('x', edge.x, targets, pull);
      if (y) edge.y = alignEdge('y', edge.y, targets, pull);
    }
    let width = size(x, from.x, from.width, edge.x), height = size(y, from.y, from.height, edge.y);
    if (even) {
      const still = { x: from.x + (x < 0 ? from.width : 0), y: from.y + (y < 0 ? from.height : 0) };
      const scale = alignScale(still, { x, y }, from, Math.max(width / from.width, height / from.height), targets, pull);
      width = from.width * scale;
      height = from.height * scale;
    }
    let to = { x: x < 0 ? from.x + from.width - width : from.x, y: y < 0 ? from.y + from.height - height : from.y, width, height };
    if (group) {
      const scale = limitScale(items, x ? width / from.width : height / from.height, session.previews);
      width = from.width * scale;
      height = from.height * scale;
      const place = (way: number, start: number, old: number, length: number) => way < 0 ? start + old - length : way ? start : start + (old - length) / 2;
      to = { x: place(x, from.x, from.width, width), y: place(y, from.y, from.height, height), width, height };
    }
    dragged = followAnchors(session.items.map(item => !chosen.has(item.id) ? item
      : turn && (item.type === 'text' || item.type === 'shape') ? resizeRotated(item, { x, y }, from, to, measureText, session.previews)
      : item === text ? resizeText(text, { x, y }, from, to, measureText, session.previews) : resizeItem(item, from, to, measureText, session.previews)), measureText, session.previews);
    if (!targets.length) { guides = []; return; }
    // Text and pictures round their sizes, so they may stop just short.
    const box = around(dragged.filter(item => chosen.has(item.id)).map(boxOf)), slack = items.some(item => item.type === 'text') ? .6 : .05;
    const changed = (start: number, length: number, was: number, old: number) => [...Math.abs(start - was) > slack ? [0] : [], ...Math.abs(start + length - was - old) > slack ? [1] : []];
    guides = findGuides(box, targets, slack, { x: changed(box.x, box.width, from.x, from.width), y: changed(box.y, box.height, from.y, from.height) });
  }

  /** An embed has just been laid out at a new size, so put the rest of the drag right. */
  function embedSized(key: string, width: number, height: number) {
    opened.embedSized(key, width, height);
    if (press?.handle?.type === 'resize' && press.last && press.items === session.items) dragResize(press.handle, press.last.at, press.last.keys);
  }

  /** Let text or a box go back to the size of what it holds. */
  function freeSize({ x }: { x: number }) {
    const [item] = selected;
    if (selected.length > 1 || item?.type !== 'text' || !item.width && !item.height || resizeKind(item) === 'text' && !x) return false;
    const { width, height, ...next } = item, freed = item.rotation ? keepCorner(item, next, measureText, session.previews) : next;
    session.replace(session.items.map(old => old === item ? freed : old));
    return true;
  }

  const pattern = $derived<{ pattern?: Pattern }>(options.pattern === 'solid' ? {} : { pattern: options.pattern });

  function drawLine(at: Point, event: Keys) {
    const { start } = press!, plain = tool === 'draw';
    const end: End = !plain && attachAt(at, event, start!.anchor?.id) || { point: lineEnd(start!.point, at, event, plain || options.route === 'straight') };
    live = { id: live?.id ?? crypto.randomUUID(), type: 'line', route: plain ? 'straight' : options.route, color, size: options.size, nodes: [start!.point, end.point],
      tail: !plain && options.tail, head: !plain && options.head, ...pattern, ...(start!.anchor ? { from: start!.anchor } : {}), ...(end.anchor ? { to: end.anchor } : {}) };
  }

  /** Shift, once the drag has begun, keeps the sides equal. Alt draws from the middle. */
  function drawShape(at: Point, event: PointerEvent) {
    const start = press!.start!.point, end = onGrid(at, event), targets = guideTargets(event), pull = guideReach(event);
    if (!event.shiftKey) { end.x = alignEdge('x', end.x, targets, pull); end.y = alignEdge('y', end.y, targets, pull); }
    let x = end.x - start.x, y = end.y - start.y;
    if (event.shiftKey) {
      const side = alignScale(start, { x: x < 0 ? -1 : 1, y: y < 0 ? -1 : 1 }, { width: 1, height: 1 }, Math.max(Math.abs(x), Math.abs(y)), targets, pull);
      x = x < 0 ? -side : side;
      y = y < 0 ? -side : side;
    }
    const from = event.altKey ? { x: start.x - x, y: start.y - y } : start;
    const box = { x: Math.min(from.x, start.x + x), y: Math.min(from.y, start.y + y), width: Math.abs(start.x + x - from.x), height: Math.abs(start.y + y - from.y) };
    live = { id: live?.id ?? crypto.randomUUID(), type: 'shape', kind: options.shape, color, size: options.size, filled: options.filled, ...pattern, ...box };
    guides = findGuides(box, targets);
  }

  function endDrag() {
    shift = { x: 0, y: 0 };
    dragged = marquee = hover = turning = undefined;
    guides = [];
    rubbing = false;
    erased = new Map();
  }

  function abandon() {
    cursor = undefined;
    if (press?.mode === 'marquee') chosen = press.before ?? new Set();
    if (press?.mode === 'handle') activeNode = undefined;
    press = live = undefined;
    endDrag();
  }

  /** Give up a drag if an undo or a reload has replaced the items it started from. */
  function outdated() {
    if (!press?.mode || press.items === session.items) return false;
    abandon();
    return true;
  }

  const resizeCursor = ({ x, y }: { x: number; y: number }) =>
    ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'][Math.round((Math.atan2(y, x) * 180 / Math.PI + frameRotation + 360) / 45) % 4];
  const handleKey = (handle: Handle) => `${handle.type}:${handle.type === 'resize' ? `${handle.x},${handle.y}` : handle.type === 'rotate' ? '' : handle.index}`;

  /** The ring shows what the pen or eraser will mark. It is moved directly, so that it keeps up with the pointer. */
  const ringed = $derived(!over ? undefined : tool === 'erase' || rubbing ? 'erase' : tool === 'draw' ? 'draw' : undefined);
  const ringSize = $derived.by(() => {
    if (ringed === 'erase') return eraserRadius(options.size) * 2;
    // While drawing, it is as wide as the newest ink, which pressure and speed change.
    if (live?.type === 'stroke') return Math.max(1, tipRadius(live) * 2 * session.view.zoom);
    return Math.max(4, options.size * session.view.zoom);
  });
  function moveRing(event: PointerEvent) {
    const rect = pane.getBoundingClientRect();
    ring.style.translate = `calc(${event.clientX - rect.left}px - 50%) calc(${event.clientY - rect.top}px - 50%)`;
    over = event.pointerType !== 'touch' && (!!press || !(event.target instanceof Element && event.target.closest('.board-tools, .board-problem')));
  }

  function boardMenu(at: Point): BoardMenu {
    return menuGroups([
      { label: 'Add text here', run: () => placeText(at) },
      { label: 'Paste here', run: () => { void pasteAt(at); } },
      onInsertEmbed && { label: 'Insert embed…', run: () => { finish(); spot = at; onInsertEmbed(); } },
      onInsertTemplate && { label: 'Insert template…', run: () => insertTemplate(at) },
      !!session.items.length && { label: 'Select all', run: selectAll },
    ], [
      onSaveTemplate && !!session.items.length && { label: 'Save as template…', run: () => saveTemplate(false) },
    ], [
      { label: options.grid ? 'Hide grid' : 'Show grid', run: () => chooseOption({ grid: !options.grid }) },
      { label: options.snap ? 'Turn off snapping' : 'Snap to grid', run: () => chooseOption({ snap: !options.snap }) },
    ], [
      !!session.items.length && { label: 'Zoom to fit', run: zoomToFit },
      session.view.zoom !== 1 && { label: 'Actual size', run: () => zoomTo(1) },
    ], [
      session.canUndo && { label: 'Undo', run: () => history(false) },
      session.canRedo && { label: 'Redo', run: () => history(true) },
    ]);
  }

  /** Actions for the selection. `target` and `node` are what was clicked, if anything. */
  function chosenMenu(target?: Element, node?: number): BoardMenu {
    const [only] = selected, single = selected.length === 1;
    const embed = target?.closest<HTMLElement>('[data-board-embed][data-object]')?.dataset.boardEmbed;
    const run = target?.closest('[data-run]'), link = run ? shownRun.get(run)?.link : undefined;
    const text = selected.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n\n');
    return itemMenu(selected, {
      change, duplicate, remove: removeChosen, copy: () => copyChosen(false), cut: () => copyChosen(true),
      only: type => { chosen = new Set(selected.filter(item => item.type === type).map(item => item.id)); },
      order: front => {
        const moved = session.items.filter(item => chosen.has(item.id)), rest = session.items.filter(item => !chosen.has(item.id));
        session.replace(front ? [...rest, ...moved] : [...moved, ...rest]);
      },
    }, [
      single && !!link && { label: 'Open link', run: () => embeds.follow(link, false) },
      single && !!embed && embedTarget(embed) && { label: 'Open file', run: () => embeds.open(embed) },
      single && only.type === 'text' && { label: 'Edit text', run: () => { chosen = new Set(); editText(only.id, only, only.text.length); } },
      selected.every(item => item.type === 'text') && { label: 'Copy text', run: () => { void embeds.copy(text); } },
      single && only.type === 'line' && node !== undefined && only.nodes.length > 2 && { label: 'Remove point', run: () => { removeNode(only, node); } },
      onSaveTemplate && { label: 'Save selection as template…', run: () => saveTemplate(true) },
    ]);
  }

  function contextMenu(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : undefined;
    // Text being edited keeps the system's own menu, and links inside embeds bring theirs.
    if (!onMenu || event.defaultPrevented || editing && target && input?.view.dom.contains(target)) return;
    event.preventDefault();
    if (target?.closest('.board-tools, .board-problem') || press?.moved || live) return;
    if (press) abandon();
    toolbar?.close();
    finish();
    hover = undefined;
    const at = boardPoint(event), handle = handleAt(at);
    const node = handle?.type === 'node' ? handle.index : undefined;
    const hit = handle && line ? line.id : itemAt(at, target);
    const within = selected.length > 1 && frame && at.x >= frame.x && at.x <= frame.x + frame.width && at.y >= frame.y && at.y <= frame.y + frame.height;
    if (hit ? !chosen.has(hit) : !within) chosen = new Set(hit ? [hit] : []);
    if (selected.length && tool !== 'select') tool = 'select';
    focus();
    onMenu(event, selected.length ? chosenMenu(target, node) : boardMenu(at), input?.view.contentDOM);
  }

  /** Whether the rotate handle being pressed is the one under the frame. */
  function belowFrame(at: Point) { return rotatePoint(at, middle(frame!), -frameRotation).y > middle(frame!).y; }

  let clicked: { hit?: string; time: number; at?: Point } = { time: 0 };

  function down(event: PointerEvent) {
    const contact = tablet.press(event);
    moveRing(event);
    const rubber = event.button === 5 || !!contact?.eraser; // The other end of some pens.
    if (press || event.button !== 0 && !rubber || editing && event.target instanceof Node && input?.view.dom.contains(event.target)) return;
    if (mod === '⌘' && event.ctrlKey && event.pointerType === 'mouse') return; // A right-click on a Mac.
    const pen = event.pointerType === 'pen' || !!contact;
    const target = event.target instanceof Element ? event.target : undefined;
    const erasing = rubber || tool === 'erase';
    // The other tools draw over whatever is there.
    const reads = !erasing && (tool === 'select' || tool === 'text');
    const block = !reads ? undefined : target?.closest<HTMLElement>('[data-board-embed]');
    // Pictures and diagrams are dragged. Rendered text is selected like any other.
    const embed = block?.dataset.object === undefined ? undefined : block;
    if (block && target?.closest(controls)) return;
    event.preventDefault();
    toolbar?.close();
    const primary = mod === '⌘' ? event.metaKey : event.ctrlKey;
    const opens = primary && tool === 'select';
    if (embed && opens) { embeds.open(embed.dataset.boardEmbed!); return; }
    const shown = reads ? target?.closest('[data-run]') : undefined;
    const run = shown ? shownRun.get(shown) : undefined;
    if (run?.link && opens) { finish(); embeds.follow(run.link, true); return; }
    const offset = block && !embed ? blockOffset(block, event) : undefined;
    const wrote = !erasing && kept && tool === 'text' && edited && !isBlank(edited);
    finish();
    focus();
    // A click away from finished text only finishes it. The next one places more.
    if (wrote) return;
    const at = boardPoint(event);
    if (event.isTrusted) pane.setPointerCapture(event.pointerId);
    hover = undefined;
    const handle = erasing || tool !== 'select' ? undefined : handleAt(at, event.pointerType === 'touch');
    if (handle) {
      if (handle.type === 'rotate') cursor = 'grabbing';
      press = { id: event.pointerId, ...at, mode: 'handle', handle, frame, below: handle.type === 'rotate' && belowFrame(at), items: session.items };
      return;
    }
    activeNode = undefined;
    const hit = erasing ? undefined : itemAt(at, target);
    const held = !!hit && chosen.has(hit);
    if (erasing) {
      chosen = new Set();
      press = { id: event.pointerId, ...at, mode: 'erase', eraser: new Eraser(session.items, measureText, session.previews), items: session.items };
      rubbing = true;
      erase(at, at);
      return;
    }
    if (tool === 'select') {
      const add = event.shiftKey;
      const mode = hit && (held || !add) ? 'move' : 'marquee';
      if (!add && !held) chosen = new Set(hit ? [hit] : []);
      press = { id: event.pointerId, ...at, mode, hit, add, before: chosen, items: session.items, offset, link: run?.link, task: run?.task?.at };
      return;
    }
    chosen = new Set();
    const text = tool === 'text' ? target?.closest<HTMLElement>('[data-board-text]')?.dataset.boardText : undefined;
    press = { id: event.pointerId, ...at, first: sampleOf(event), contact, text,
      start: tool === 'line' && attachAt(at, event) || { point: onGrid(at, event) } };
    if (text) editText(text, at, offset);
    if (tool !== 'draw') return;
    if (pen) begin(true);
  }

  const sampleOf = (event: PointerEvent): InkSample => ({ x: event.clientX, y: event.clientY, pressure: event.pressure, time: event.timeStamp });

  function inked(samples: InkSample[]) {
    if (samples.length) heard = { sample: samples.at(-1)!, at: performance.now() };
    return samples.map((sample): BoardPoint => {
      const { x, y } = boardPoint({ clientX: sample.x, clientY: sample.y });
      return [x, y, ink.add(sample)];
    });
  }

  function begin(pen: boolean) {
    ink = new Ink(pen, options.size);
    live = { id: crypto.randomUUID(), type: 'stroke', color, size: options.size, pressure: true, ...pattern, points: inked(press!.contact?.take() ?? [press!.first!]) };
    cancelAnimationFrame(holding);
    holding = requestAnimationFrame(hold);
  }

  /** A pen held still sends no moves, and maybe nothing at all, but its ink still responds to pressure and time. */
  function hold() {
    if (!press || live?.type !== 'stroke' || !heard) return;
    const waiting = press.contact?.take() ?? [], still = performance.now() - heard.at;
    if (waiting.length) extend(waiting);
    else if (still > 30) {
      const { sample } = heard, value = ink.add({ ...sample, time: sample.time + still });
      const [x, y, before] = live.points.at(-1)!;
      if (Math.abs(value - before) >= .01) live = { ...live, points: [...live.points, [x, y, value]] };
    }
    holding = requestAnimationFrame(hold);
  }

  function extend(samples: InkSample[]) {
    if (live?.type === 'stroke' && samples.length) live = { ...live, points: [...live.points, ...inked(samples)] };
  }

  function move(event: PointerEvent) {
    moveRing(event);
    if (!press) {
      const at = boardPoint(event);
      if (!editing && !placed) spot = at;
      const handle = tool === 'select' ? handleAt(at) : undefined;
      near = handle && handleKey(handle);
      cursor = !handle ? undefined : handle.type === 'resize' ? resizeCursor(handle) : handle.type === 'rotate' ? 'grab' : 'move';
      if (tool === 'line' && !handle && !(event.target instanceof Element && event.target.closest('.board-tools'))) attachAt(at, event); else hover = undefined;
      return;
    }
    if (event.pointerId !== press.id || outdated()) return;
    const at = boardPoint(event);
    if (press.mode === 'erase') {
      erase(press, at);
      press.x = at.x;
      press.y = at.y;
      return;
    }
    if (press.mode) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < dragDistance / session.view.zoom) return;
      press.moved = true;
      if (press.mode === 'move') dragMove(at, event);
      else if (press.mode === 'marquee') surround(press, at);
      else if (press.handle?.type === 'resize') dragResize(press.handle, at, event);
      else if (press.handle?.type === 'rotate') dragRotate(at, event);
      else if (press.handle) dragNode(press.handle as Handle & { type: 'node' }, at, event);
      return;
    }
    if (tool === 'line' || tool === 'shape' || tool === 'draw' && (event.altKey || event.shiftKey || live?.type === 'line')) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < dragDistance / session.view.zoom) return;
      press.moved = true;
      if (tool === 'shape') drawShape(at, event); else drawLine(at, event);
      return;
    }
    if (!live) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < dragDistance / session.view.zoom) return;
      press.moved = true;
      if (tool === 'text') {
        const view = press.text && input?.view;
        if (view) view.dispatch({ selection: { anchor: view.state.selection.main.anchor, head: view.posAtCoords({ x: event.clientX, y: event.clientY }, false) } });
        return;
      }
      begin(false);
    }
    if (press.contact) { extend(press.contact.take()); return; }
    const samples = event.getCoalescedEvents?.() ?? [];
    extend((samples.length ? samples : [event]).map(sampleOf));
  }

  function up(event: PointerEvent) {
    if (!press || event.pointerId !== press.id || outdated()) return;
    if (press.mode && event.type === 'pointercancel') { abandon(); return; }
    if (press.contact) extend(press.contact.take());
    const { x, y, text, mode, hit, add, moved, link, task, offset, handle, eraser } = press;
    press = hover = undefined;
    guides = [];
    if (mode) {
      const by = shift, items = dragged, turned = turning?.by;
      endDrag();
      spot = boardPoint(event);
      if (mode === 'erase') { if (eraser?.erased.size) session.replace(eraser.result()); }
      else if (handle) {
        if (handle.type === 'rotate') {
          cursor = 'grab';
          if (moved) { if (items && turned) session.replace(items); }
          else if (event.timeStamp - clicked.time < 400 && clicked.hit === 'rotate') {
            clicked = { time: 0 };
            if (ownAngle && frame && frameRotation) session.replace(rotateItems(session.items, chosen, -frameRotation, middle(frame), measureText, session.previews));
          } else clicked = { hit: 'rotate', time: event.timeStamp };
        } else if (moved) { if (items) session.replace(items); }
        else if (line && handle.type === 'node') {
          const node = `${line.id}:${handle.index}`;
          activeNode = { id: line.id, index: handle.index };
          if (event.timeStamp - clicked.time < 400 && clicked.hit === node && removeNode(line, handle.index)) clicked = { time: 0 };
          else clicked = { hit: node, time: event.timeStamp };
        } else if (handle.type === 'resize') {
          const edge = `${handle.x},${handle.y}`;
          if (event.timeStamp - clicked.time < 400 && clicked.hit === edge && freeSize(handle)) clicked = { time: 0 };
          else clicked = { hit: edge, time: event.timeStamp };
        }
        return;
      } else if (moved) {
        if (mode === 'move' && (by.x || by.y)) session.replace(moveItems(session.items, chosen, by.x, by.y));
      }
      else if (add && hit) {
        const next = new Set(chosen);
        if (!next.delete(hit)) next.add(hit);
        chosen = next;
      } else if (hit && event.timeStamp - clicked.time < 400 && clicked.hit === hit) {
        const item = session.items.find(item => item.id === hit);
        if (item?.type === 'text') {
          chosen = new Set();
          editText(hit, { x, y }, offset);
        }
      } else if (hit && link) embeds.follow(link, primaryKey(event));
      else if (hit && task !== undefined) toggleTask(hit, task);
      else if (!hit && !add && !clicked.hit && clicked.at && event.timeStamp - clicked.time < 400 && Math.hypot(x - clicked.at.x, y - clicked.at.y) < 8 / session.view.zoom) {
        placeText({ x, y });
        clicked = { time: 0 };
        return;
      } else if (hit) chosen = new Set([hit]); // A plain click on one of a group picks just that one.
      clicked = moved ? { time: 0 } : { hit, time: event.timeStamp, at: { x, y } };
      return;
    }
    if (live) {
      const made = live;
      live = undefined;
      spot = boardPoint(event);
      if (made.type === 'stroke') { session.add(made); return; }
      const bounds = itemFrame(made);
      if (event.type === 'pointercancel' || (made.type === 'shape' ? Math.min(bounds.width, bounds.height) : Math.max(bounds.width, bounds.height)) < 1) return;
      session.add(made);
      // Its handles are ready at once, except while sketching or placing several.
      if (tool !== 'draw' && !kept) { tool = 'select'; chosen = new Set([made.id]); }
    } else if (event.type === 'pointercancel') return;
    else if (tool === 'text' && !text) placeText({ x, y });
  }

  function history(redo: boolean) {
    finish();
    activeNode = undefined;
    if (redo) session.redo(); else session.undo();
    focus();
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape' && input && completionStatus(input.view.state) === 'active') {
      event.preventDefault();
      event.stopPropagation();
      closeCompletion(input.view);
      return;
    }
    if (event.key === 'Escape' && toolbar?.close()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (press && !press.text) {
      // Nothing may change under a drag.
      event.preventDefault();
      event.stopPropagation();
      if (event.key === 'Escape') abandon();
      return;
    }
    if (primaryKey(event) && !event.altKey && event.code === 'Quote') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.shiftKey) chooseOption({ grid: !options.grid });
      else chooseOption({ snap: !options.snap });
      return;
    }
    if (primaryKey(event) && !event.altKey && /^[-_=+0]$/.test(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === '0') zoomTo(1); else zoomStep(/[=+]/.test(event.key));
      return;
    }
    if (event.key === 'Escape' && (editing || placed)) {
      event.preventDefault();
      event.stopPropagation();
      keptTool = undefined;
      finish();
      return;
    }
    if (editing) return;
    if (onMenu && (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10')) {
      event.preventDefault();
      event.stopPropagation();
      onMenu(event, selected.length ? chosenMenu() : boardMenu({ x: caret.x, y: caret.y + textSize * lineHeight / 2 }), input?.view.contentDOM);
      return;
    }
    const shortcut = placed ? undefined : boardShortcut(event, mod === '⌘');
    if (shortcut) {
      event.preventDefault();
      event.stopPropagation();
      // Holding a key down is not pressing it twice.
      if (event.repeat && shortcut !== 'thinner' && shortcut !== 'thicker') return;
      toolbar?.close();
      useShortcut(shortcut, inUse(shortcut) || undefined);
      return;
    }
    if (event.key === 'Tab') {
      // With no text to indent, Tab reaches the toolbar, unless a click has just placed the caret.
      if (placed) event.preventDefault();
      event.stopPropagation();
      return;
    }
    const primary = primaryKey(event);
    const key = event.key.toLowerCase();
    if (!press && selectionKey(event, primary)) {
      event.preventDefault();
      event.stopPropagation();
    } else if (primary && !event.altKey && (key === 'z' || key === 'y' && mod !== '⌘')) {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    } else if (event.key === ' ' || event.key === 'Enter' || !placed && !event.ctrlKey && !event.metaKey && (event.key.length === 1 || event.key === 'Dead')) event.preventDefault();
  }

  let wheeled: { box?: Element | null; time: number } = { time: -Infinity };
  /** The box that a scroll belongs to. One that starts on the board keeps panning it, whatever passes under the pointer. */
  function scrolling(event: WheelEvent) {
    const fresh = event.timeStamp - wheeled.time > 300;
    const box = !fresh ? wheeled.box : event.target instanceof Element ? event.target.closest('.board-embed.tall')?.querySelector(scrollers) : undefined;
    const fits = !box || box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1;
    wheeled = { box: fits ? undefined : box, time: event.timeStamp };
    return !fits;
  }

  export function wheel(event: WheelEvent) {
    if (!press && !event.ctrlKey && !event.metaKey && scrolling(event)) return;
    event.preventDefault();
    if (press) return;
    const scale = event.deltaMode === 1 ? 20 : 1;
    // Browsers report a trackpad pinch as Ctrl and small wheel steps.
    if (event.ctrlKey || event.metaKey) {
      const delta = Math.max(-50, Math.min(50, event.deltaY * scale));
      zoomTo(session.view.zoom * Math.exp(-delta / 100), event);
      return;
    }
    const { zoom } = session.view;
    const dx = event.deltaX * scale / zoom, dy = event.deltaY * scale / zoom;
    session.view = { x: session.view.x + dx, y: session.view.y + dy, zoom };
    if (spot && !placed && !editing) spot = { x: spot.x + dx, y: spot.y + dy };
  }

  /** Pan just enough to keep the caret in view, clear of the toolbar. */
  function reveal(caret: { left: number; top: number; bottom: number }) {
    if (!editing || press) return;
    const rect = pane.getBoundingClientRect();
    const past = (start: number, end: number, low: number, high: number) => start < low ? start - low : Math.max(0, end - high);
    const dx = past(caret.left, caret.left, rect.left + 24, rect.right - 48);
    const dy = past(caret.top, caret.bottom, rect.top + covered + 16, rect.bottom - 80);
    const { x, y, zoom } = session.view;
    if (dx || dy) session.view = { x: x + dx / zoom, y: y + dy / zoom, zoom };
  }

  function textInput(node: HTMLElement) {
    const created = input = boardInput(node, typed, reveal, () => !!editing || placed, completion);
    const copying = ['beforecopy', 'beforecut', 'copy', 'cut'] as const;
    for (const type of copying) node.addEventListener(type, copyEvent as EventListener, true);
    return { destroy: () => { input = undefined; created.view.destroy(); } };
  }

  // Links, players and page buttons inside an embed work as they do in a note.
  const controls = 'button, audio, video, summary, iframe, [data-note]:not(.wb-image), [data-web-link], [data-tag]';
  function embedClick(event: MouseEvent) {
    const box = event.target instanceof Element ? event.target.closest<HTMLElement>('.wb-checkbox') : null;
    const block = box?.closest<HTMLElement>('[data-board-embed]');
    // Tasks inside an embedded note belong to that note.
    if (box && block && !box.closest('.wb-note-embed')) {
      const dom = box.closest<HTMLElement>('.cm-editor'), view = dom && EditorView.findFromDOM(dom);
      const id = block.closest<HTMLElement>('[data-board-text]')?.dataset.boardText;
      if (view && id) toggleTask(id, Number(block.dataset.start) + view.posAtDOM(box));
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.target instanceof Element && event.target.closest(controls)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  const embedded = embedHost(untrack(() => embeds), (key, preview) => opened.embedShown(key, preview), embedSized);
  const linkTitle = (link: TextLink) => 'web' in link ? link.web : 'tag' in link ? 'Find notes with this tag' : embeds.missing(link) ? 'Linked note not found' : 'Open linked note';
  const sized = (source: string) => !!embedPicture(source)?.width;
  /** Only a lone box is held to a height, and only some embeds fill the width they are given. */
  function fit(item: BoardText, line: TextLine) {
    const { width } = item, height = resizeKind(item) === 'box' ? item.height : undefined;
    const fills = !line.rich && !embedPicture(line.embed!) && embedKind(line) !== 'fixed';
    return { width: width && fills ? `${width}px` : undefined, most: width && !fills ? `${width}px` : undefined, height };
  }
  $effect(() => { input?.wrap(!!edited?.width); });

  // Embeds draw only what is in view, and can't tell that the board moved.
  $effect(() => {
    void session.view;
    for (const dom of pane.querySelectorAll<HTMLElement>('.board-embed .cm-editor')) EditorView.findFromDOM(dom)?.requestMeasure();
  });

  /** Where to put new content: a point on screen, or wherever typing would go. */
  export function insertionPoint(client?: { clientX: number; clientY: number }) {
    finish();
    return client ? onGrid(boardPoint(client)) : { x: place.x, y: place.y };
  }

  // Svelte's wheel handlers are passive; panning must stop the page's own scrolling.
  function pannable(node: HTMLElement) {
    // WebKit on macOS reports a pinch as its own gesture events instead.
    let start = 1;
    const gesture = (event: Event) => {
      event.preventDefault();
      const { scale, clientX, clientY } = event as Event & { scale: number; clientX: number; clientY: number };
      if (event.type === 'gesturestart') start = session.view.zoom;
      else zoomTo(start * scale, { clientX, clientY });
    };
    const gestures = ['gesturestart', 'gesturechange'];
    node.addEventListener('wheel', wheel, { passive: false });
    for (const name of gestures) node.addEventListener(name, gesture);
    return { destroy: () => {
      node.removeEventListener('wheel', wheel);
      for (const name of gestures) node.removeEventListener(name, gesture);
    } };
  }

  // The prop is already empty when the tab closes. A mounted editor keeps one session.
  const opened = untrack(() => session);
  onMount(() => {
    covered = parseFloat(getComputedStyle(pane).paddingTop) || 0;
    if (!opened.shown) zoomToFit();
    opened.shown = true;
    // Outside the desktop app there is nothing to listen to.
    const listening = desktop.onPenSample(sample => tablet.receive(sample)).catch(() => undefined);
    return () => { void listening.then(stop => stop?.()); };
  });
  onDestroy(() => { cancelAnimationFrame(holding); opened.stopTyping(); });
</script>

{#snippet drawn(item: BoardItem)}
  {#if item.type === 'stroke'}<path d={strokePath(item)} style:fill={colorStyle(item.color)} />
  {:else if item.type === 'shape'}{@const turned = item.rotation ? `rotate(${item.rotation} ${middle(item).x} ${middle(item).y})` : undefined}
    <path d={shapePath(item)} transform={turned} style:fill={item.filled ? colorStyle(item.color) : 'none'} fill-opacity=".14" style:stroke={item.pattern ? 'none' : colorStyle(item.color)} stroke-width={item.size} stroke-linejoin="round" />
    {#if item.pattern}<path class="line" d={shapeMarks(item)} transform={turned} style:stroke={colorStyle(item.color)} stroke-width={item.size} />{/if}
  {:else if item.type === 'line'}<path class="line" d={linePath(item)} style:stroke={colorStyle(item.color)} stroke-width={item.size} />
    {#if item.head || item.tail}<path class="line" d={headPath(item)} style:stroke={colorStyle(item.color)} stroke-width={item.size} />{/if}
  {/if}
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions (the text input inside is the keyboard target) -->
<div class="board" style:--board-line={lineHeight} class:selecting={tool === 'select'} class:writing={tool === 'text'} class:erasing={tool === 'erase'} bind:this={pane} bind:clientWidth={width} bind:clientHeight={height} style:cursor={cursor} use:pannable onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up} oncontextmenu={contextMenu} onpointerleave={() => { if (!press) { hover = undefined; over = false; } }} class:ringed={!!ringed} class:underlaps>
  {#if grid}<svg class="grid" class:dots={options.gridStyle === 'dots'} aria-hidden="true"><path d={grid.minor} style:opacity={grid.fade * (options.gridStyle === 'dots' ? .8 : .45)} /><path d={grid.major} style:opacity=".9" /></svg>{/if}
  <div class="board-items" style:transform={`scale(${session.view.zoom}) translate(${-session.view.x}px, ${-session.view.y}px)`}>
    {#each shown as item (item.id)}
      {#if item.type === 'text' && item.id !== editing}
        {@const pad = textPad(item)}
        <div class="board-text" style:color={colorStyle(item.color)} class:chosen={chosen.has(item.id)} class:erased={erased.has(item.id)} style:rotate={item.rotation ? `${item.rotation}deg` : undefined} style:translate={chosen.has(item.id) ? `${shift.x}px ${shift.y}px` : undefined} data-board-text={item.id} style:left={`${item.x - pad}px`} style:top={`${item.y}px`} style:padding-inline={pad ? `${pad}px` : undefined} style:font-size={`${item.size}px`} style:width={item.width ? `${item.width + pad * 2}px` : undefined}>
          {#each textRows(item, measureText) as { key, line, indent, pieces } (key)}
            {#if line.embed}
              {@const box = fit(item, line)}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (only filters clicks meant for the board) -->
              <div class="board-embed editor-host" class:rich={line.rich} class:sized={!line.rich && sized(line.embed)} class:fit={!!item.width} class:tall={!!box.height} data-board-embed={line.embed} data-object={line.object ? '' : undefined} data-start={line.from} data-end={line.to}
                style:color={line.rich ? colorStyle(item.color) : undefined} style:--wb-editor-font-size={line.rich ? `${item.size}px` : undefined} style:--scale={line.rich ? item.size / textSize : undefined}
                style:width={box.width} style:max-width={box.width ? 'none' : box.most} style:height={box.height ? `${box.height}px` : undefined} style:--box-height={box.height ? `${box.height}px` : undefined}
                onclickcapture={embedClick} use:embedded={{ key: previewKey(line, item), source: line.embed, stamp: embeds.stamp(line.embed) }}></div>
            {:else}
            <div style:font-size={`${line.scale}em`} style:height={`${lineHeight}em`} style:padding-left={indent ? `${indent}px` : undefined}>{#each pieces as { run, start, text } (`${run.from} ${start}`)}{#if run.task}{@const look = taskAppearance(run.task.status)}<span class="bt-task" data-run role="img" aria-label={`Task: ${look.label}`} use:shows={run}>{text}<span class="wb-task-box" data-tone="box" data-filled={look.filled ? '' : undefined}><svg viewBox="0 0 24 24"><path d={look.path} /></svg></span></span>{:else if run.link}<span class={`bt-link ${styleClass(run.style)}`} class:missing={embeds.missing(run.link)} data-run title={linkTitle(run.link)} use:shows={run}>{text}</span>{:else}<span class={styleClass(run.style)}>{text}</span>{/if}{/each}</div>
            {/if}
          {/each}
        </div>
      {/if}
    {/each}
    <svg aria-hidden="true">
      {#each shown as item (item.id)}{#if item.type !== 'text'}{@const by = shifted(item)}{@const erasure = erased.get(item.id)}<g transform={by.x || by.y ? `translate(${by.x} ${by.y})` : undefined}>
        {#if erasure}{#each erasure.kept as part (part.id)}{@render drawn(part)}{/each}<g class="erased">{#each erasure.gone as part (part.id)}{@render drawn(part)}{/each}</g>{:else}{@render drawn(item)}{/if}</g>{/if}{/each}
      {#if live}{@render drawn(live)}{/if}
    </svg>
    <div class="board-input" style:color={colorStyle(edited?.color ?? color)} class:idle={!editing && !placed} class:editing={!!editing} use:textInput onkeydowncapture={keydown} onfocusout={blurred}
      style:left={`${caret.x}px`} style:top={`${caret.y}px`} style:font-size={`${edited?.size ?? textSize}px`} style:width={edited?.width ? `${edited.width}px` : undefined}></div>
  </div>
  <!-- Drawn at its real size on screen, so WebKit knows all it has to repaint. -->
  <svg class="overlay" aria-hidden="true">
    {#if guides.length}
      {@const met = new Set(guides.flatMap(guide => guide.ids))}
      <g class="guides">
      {#each shown as item (item.id)}{#if met.has(item.id)}<polygon class="aligned" points={edgesOf(item)} />{/if}{/each}
      {#each guides as { axis, at, from, to } (`${axis} ${at}`)}
        {@const start = onScreen(axis === 'x' ? { x: at, y: from, width: 0, height: to - from } : { x: from, y: at, width: to - from, height: 0 })}
        <line class="guide" x1={start.x} y1={start.y} x2={start.x + start.width} y2={start.y + start.height} />
      {/each}
      </g>
    {/if}
    {#each selected as item (item.id)}
      {#if item !== line && !(turning && item.type !== 'text' && item.type !== 'shape')}
        {@const alone = selected.length === 1}{@const ink = !alone && (item.type === 'stroke' || item.type === 'line')}{@const box = ink ? boardBounds([item])! : frameOf(item)}{@const by = shifted(item)}
        {@const room = item.type === 'text' && resizeKind(item) === 'text' || ink ? 0 : alone ? 6 : item.type === 'shape' ? item.size / 2 * session.view.zoom : 4}
        {@const place = onScreen({ ...box, x: box.x + by.x, y: box.y + by.y }, room)}
        <rect class="outline" {...place} rx="4" transform={spun(place, rotationOf(item))} />
      {/if}
    {/each}
    {#if frame && (selected.length > 1 || turning && !ownAngle)}{@const place = onScreen(frame, 6)}<rect class="outline group" {...place} transform={spun(place, frameRotation)} />{/if}
    {#each handles as handle (handleKey(handle))}
      {@const { x, y } = onScreen({ ...handle.at, width: 0, height: 0 })}{@const hot = near === handleKey(handle)}
      {#if handle.type === 'resize'}
        {@const scales = handleScales(selected, handle)}{@const wide = scales ? 9 : !handle.x ? 16 : !handle.y ? 6 : 8}{@const tall = scales ? 9 : !handle.y ? 16 : !handle.x ? 6 : 8}
        <rect class="handle" class:scales class:hot x={x - wide / 2} y={y - tall / 2} width={wide} height={tall} rx={scales ? 4.5 : handle.x && handle.y ? 2 : 3} transform={frameRotation ? `rotate(${frameRotation} ${x} ${y})` : undefined} />
      {:else if handle.type === 'rotate' && frame}
        {@const from = onScreen({ ...middle(frame), width: 0, height: 0 })}{@const far = Math.hypot(x - from.x, y - from.y) || 1}{@const base = (far - rotateStem) / far}
        <line class="stem" x1={from.x + (x - from.x) * base} y1={from.y + (y - from.y) * base} x2={x} y2={y} />
        <g class="rotate" class:hot={hot || !!turning} transform={`translate(${x} ${y})`}><circle r="10" /><path transform="scale(.5) translate(-12 -12)" d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5" /></g>
      {:else if handle.type !== 'rotate'}<circle class="handle" class:middle={handle.type === 'middle'} class:active={handle.type === 'node' && activeNode?.id === line?.id && activeNode?.index === handle.index} cx={x} cy={y} r={handle.type === 'node' ? 5 : 3.5} />{/if}
    {/each}
    {#if hover}
      {@const item = shown.find(item => item.id === hover?.id)}
      {#if item}<polygon class="attaching" points={edgesOf(item)} />{#each anchorsOf(item) as { x, y }, i (i)}<circle class="anchor" cx={x} cy={y} r="4" />{/each}{/if}
      {#if hover.point}{@const { x, y } = onScreen({ ...hover.point, width: 0, height: 0 })}<circle class="attach" cx={x} cy={y} r="6" />{/if}
    {/if}
    {#if marquee}<rect class="marquee" {...onScreen(marquee)} />{/if}
  </svg>
  <div class="ring" class:erase={ringed === 'erase'} hidden={!ringed} aria-hidden="true" bind:this={ring} style:width={`${ringSize}px`} style:height={`${ringSize}px`} style:color={colorStyle(color)}></div>
  {#if turning}{@const { x, y } = onScreen({ ...turning.at, width: 0, height: 0 })}<div class="angle glass" aria-hidden="true" style:left={`${x + 18}px`} style:top={`${y + 18}px`}>{Math.round(turning.angle) || 0}°</div>{/if}
  {#if !session.items.length && !live && !placed}
    <p class="board-hint">Double-click to add text, pick a tool to draw, or drop in a file.{#if hasTemplates && onInsertTemplate}<br />Press {mod === '⌘' ? '⌥' : 'Alt'} T to start from a template.{/if}</p>
  {/if}
  <BoardTools bind:this={toolbar} {tool} {kept} {arrow} options={current} {mixed} {selectionMenu} color={edited?.color ?? (selected[0]?.color ?? color)} {mod} canUndo={session.canUndo} canRedo={session.canRedo}
    wordy={selected.length ? selected.every(item => item.type === 'text') : !!edited} onFocus={focus} onTool={next => useShortcut(next)} onKeep={next => chooseTool(next, true)} onOption={chooseOption} onColor={chooseColor} onUndo={() => history(false)} onRedo={() => history(true)} onTemplate={onInsertTemplate && (() => insertTemplate(viewCentre()))} />
  <!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
  <div class="board-tools zoom glass" use:tooltips onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()}>
    <button type="button" aria-label="Zoom out" {...tip('Zoom out', `${mod} −`)} disabled={session.view.zoom <= minZoom} onclick={() => zoomStep(false)}><Minus size={15} /></button>
    <button type="button" class="percent" aria-label={session.view.zoom === 1 ? 'Zoom to fit' : 'Actual size'} {...session.view.zoom === 1 ? tip('Zoom to fit', 'Shift 1') : tip('Actual size', `${mod} 0`)}
      onclick={() => session.view.zoom === 1 ? zoomToFit() : zoomTo(1)}>{Math.round(session.view.zoom * 100)}%</button>
    <button type="button" aria-label="Zoom in" {...tip('Zoom in', `${mod} +`)} disabled={session.view.zoom >= maxZoom} onclick={() => zoomStep(true)}><Plus size={15} /></button>
  </div>
  {#if session.problem}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions (keeps clicks off the canvas) -->
    <div class="board-problem" role="alert" onpointerdown={event => event.stopPropagation()}>
      <span>Not saved. {session.problem}</span>
      <button type="button" onclick={() => { void session.flush(); }}>Try again</button>
      {#if session.path}<button type="button" onclick={() => { finish(); void session.refresh(true); }}>Discard my changes and reload</button>{/if}
    </div>
  {/if}
</div>

<style>
  /* The padding moves nothing. It tells the script how much the titlebar covers. */
  .board { position: absolute; inset: 0; padding-top: var(--workspace-top-edge, 0px); overflow: clip; touch-action: none; cursor: crosshair; user-select: none; -webkit-user-select: none; }
  .board-items { position: absolute; inset: 0 auto auto 0; width: 0; height: 0; transform-origin: 0 0; }
  .board-items > svg { position: absolute; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
  .board-text, .board-input { position: absolute; margin: 0; padding: 0; border: 0; font-family: var(--font); line-height: var(--board-line); letter-spacing: normal; white-space: pre; }
  .board-text { cursor: inherit; }
  .board.selecting { cursor: default; }
  .board.writing, .board.writing .board-embed { cursor: text; }
  /* Other tools draw over players, web pages and links. */
  .board:not(.selecting, .writing) .board-embed { cursor: inherit; }
  .board:not(.selecting, .writing) .board-embed :global(*) { pointer-events: none; }
  .board.ringed, .board.ringed :global(*) { cursor: none; }
  .board-text.chosen { cursor: move; }
  g.erased, .board-text.erased { opacity: .25; }
  /* The ring is drawn just outside the area it marks, with a halo that shows on any colour. */
  .ring { position: absolute; z-index: 1; inset: 0 auto auto 0; border-radius: 50%; box-shadow: 0 0 0 1.5px currentColor, 0 0 0 2.5px var(--paper); pointer-events: none; }
  .ring[hidden] { display: none; }
  .ring.erase { color: var(--muted) !important; background: color-mix(in srgb, var(--muted) 12%, transparent); }
  .angle { position: absolute; z-index: 2; padding: 3px 7px; border-radius: 7px; color: var(--ink); font-size: 12px; font-variant-numeric: tabular-nums; pointer-events: none; }
  svg.grid, svg.overlay { position: absolute; pointer-events: none; inset: 0; width: 100%; height: 100%; }
  .grid path { fill: none; stroke: var(--line); }
  /* Dots cover far less than lines, so they need a stronger colour. */
  .grid.dots path { stroke: color-mix(in srgb, var(--faint) 80%, transparent); stroke-width: 2; stroke-linecap: round; }
  .grid.dots path:last-child { stroke-width: 3; }
  path.line { fill: none; stroke-linecap: round; stroke-linejoin: round; }
  .handle, .attach, .anchor { fill: var(--paper); stroke: var(--teal); stroke-width: 1.5; }
  /* Solid dots scale what is selected; hollow bars and squares only change its box. */
  .handle.scales { fill: var(--teal); stroke: var(--paper); }
  .handle.hot { stroke-width: 2.5; }
  .stem { stroke: var(--ring); stroke-width: 1.5; }
  .rotate circle { fill: var(--paper); stroke: var(--ring); stroke-width: 1.5; }
  .rotate path { fill: none; stroke: var(--teal); stroke-width: 2.6; stroke-linecap: round; stroke-linejoin: round; }
  .rotate.hot circle { fill: var(--teal); stroke: var(--teal); }
  .rotate.hot path { stroke: var(--paper); }
  .handle.middle { opacity: .55; }
  .handle.active { fill: var(--teal); }
  .attach { fill: var(--teal); stroke: var(--paper); stroke-width: 2; }
  .attaching { fill: none; stroke: var(--teal); stroke-width: 1.5; stroke-linejoin: round; }
  /* Faded as a group, so that guides don't darken where they cross or run along an edge. */
  .guides { fill: none; stroke: var(--accent); stroke-width: 1; opacity: .65; }
  .aligned { stroke-linejoin: round; }
  .guide { stroke-dasharray: 2 3; shape-rendering: crispEdges; }
  .outline.group { stroke-dasharray: 4 3; }
  .outline { fill: none; stroke: var(--ring); stroke-width: 1.5; }
  .marquee { fill: var(--teal-wash); stroke: var(--ring); }
  .board-embed { --wb-editor-font-size: 16px; width: max-content; max-width: 640px; padding-block: 4px; color: var(--ink); white-space: normal; cursor: default; }
  .board-embed.sized { max-width: none; }
  .board-embed.rich { max-width: 800px; padding-block: 0; cursor: text; }
  .board-embed.rich[data-object] { cursor: default; }
  .board-embed.rich :global(.cm-scroller) { line-height: var(--board-line); }
  .board-embed.rich :global(.wb-rendered-divider) { min-width: 320px; }
  .board-embed.rich :global(.wb-fenced-mermaid img) { width: calc(var(--wb-diagram-width) * var(--scale)); max-width: calc(800px * var(--scale)); max-height: none; }
  .board-embed.rich[data-object]:not(.fit) { max-width: calc(800px * var(--scale)); }
  .board-embed.rich.fit :global(.wb-fenced-mermaid img) { max-width: 100%; }
  /* CodeMirror keeps an empty line on each side of a block; notes need them for the caret, boards don't. */
  .board-embed.rich :global(.cm-content:has(> .wb-rendered) > .cm-line:is(:first-child, :last-child):has(> br:only-child)) { height: 0; overflow: hidden; }
  .board-embed.rich :global(.wb-code-line:has(> .wb-code-fence)) { line-height: .7; }
  .board-embed.rich :global(:is(.wb-list-fold, .wb-heading-fold)) { pointer-events: none; }
  .board-embed :global(.cm-editor > .cm-scroller > .cm-content) { min-height: 0; max-width: none; padding: 0; }
  .board-embed :global(.cm-scroller) { max-height: none !important; overflow: visible !important; }
  .board-embed :global(:is(.wb-note-embed, .wb-attachment)) { margin-block: 0; background: var(--paper); }
  .board-embed.sized :global(.wb-image img) { max-width: none; max-height: none; }
  .board-embed.sized.fit :global(.wb-image img) { max-width: 100%; }
  .board-embed :global(.wb-pdf-scroll) { width: 480px; max-height: none !important; }
  .board-embed.fit :global(:is(.wb-pdf-scroll, .wb-attachment video, .wb-attachment audio, .wb-pdf-scroll canvas)) { width: 100%; }
  .board-embed.fit :global(:is(.wb-attachment video, .wb-canvas-diagram)) { max-height: none; }
  .board-embed.fit :global(.wb-web-embed) { inline-size: 100% !important; margin-block: 0; }
  .board-embed.tall :global(:is(.wb-note-embed, .wb-attachment, .wb-web-embed):not(.wb-note-embed *)) { height: calc(var(--box-height) - 8px); overflow: auto; overscroll-behavior: contain; }
  .board-input { width: max-content; }
  .board-input :global(::selection) { background: var(--selection-fill); }
  .board :global(.bt-bold) { font-weight: 700; }
  .board :global(.bt-italic) { font-style: italic; }
  .board :global(.bt-strike) { text-decoration: line-through; }
  .board :global(.bt-code) { font-family: var(--mono); font-size: .9em; line-height: 0; }
  .board :global(.bt-highlight) { border-radius: 3px; background: light-dark(#f3d98b, #6b5523); }
  .board :global(.bt-highlight[class*='wb-highlight-']) { background: color-mix(in srgb, var(--wb-highlight-color) 40%, transparent); }
  .board :global(.bt-link) { color: var(--teal); text-decoration: underline; text-decoration-color: var(--ring); text-underline-offset: .19em; }
  .board :global(.bt-link.bt-strike) { text-decoration-line: underline line-through; }
  .board.selecting .bt-link, .board.selecting .bt-task { cursor: pointer; }
  .bt-link.missing { opacity: .75; }
  .bt-task { position: relative; -webkit-text-fill-color: transparent; }
  .bt-task .wb-task-box { --task-box-size: .95em; position: absolute; inset: 50% auto auto 0; translate: 0 -50%; }
  .board :global(.bt-mark) { color: var(--faint); }
  .board-input:not(.editing), .board-input:not(.editing) :global(*) { pointer-events: none; }
  .board-input.editing { user-select: text; -webkit-user-select: text; cursor: text; }
  .board-input.idle { opacity: 0; }
  .board :global(.board-tip) { position: absolute; z-index: 2; display: flex; align-items: center; gap: 6px; width: max-content; max-width: calc(100% - 16px); padding: 5px 8px; border-radius: 7px; color: var(--ink); font-size: 12px; pointer-events: none; }
  .board :global(.board-tip kbd) { padding: 2px 4px; border-radius: 4px; background: var(--teal-wash); color: var(--muted); }
  .board-hint { position: absolute; inset: calc(45% + var(--workspace-top-edge, 0px) * .55) 0 auto; margin: 0; text-align: center; color: var(--faint); font-size: 14px; pointer-events: none; }
  .board-tools { position: absolute; bottom: 20px; left: 50%; translate: -50%; display: flex; gap: 2px; padding: 4px; border-radius: 12px; cursor: default; }
  .board-tools button { display: grid; place-items: center; width: 32px; height: 28px; border-radius: 8px; color: var(--muted); }
  .board-tools.zoom { left: 20px; translate: none; }
  .board-tools.zoom button { width: 26px; }
  .board-tools.zoom .percent { width: 44px; font-size: 12px; font-variant-numeric: tabular-nums; }
  .board-tools button:enabled:hover { background: var(--teal-wash); color: var(--ink); }
  .board-problem { position: absolute; inset: calc(var(--workspace-top-edge, 0px) + 12px) 12px auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: fit-content; max-width: calc(100% - 24px); margin-inline: auto; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--raised); color: var(--danger); cursor: default; }
  .board-problem button { padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; color: var(--ink); }
</style>
