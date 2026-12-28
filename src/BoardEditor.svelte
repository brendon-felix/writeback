<script lang="ts">
  import { closeCompletion, completionStatus, type CompletionSource } from '@codemirror/autocomplete';
  import { EditorView } from '@codemirror/view';
  import { flushSync, onDestroy, onMount, untrack } from 'svelte';
  import { Eraser, Minus, MousePointer2, Pencil, Plus, Redo2, Undo2 } from 'lucide-svelte';
  import { boardBounds, boardColors, colorStyle, isBlank, lineHeight, moveItem, strokeInside, strokePath, strokeTouches, textBounds, textOffset, type BoardColor, type BoardItem, type BoardPoint, type BoardStroke, type BoardText } from './board';
  import { embedHost, type BoardEmbeds } from './board-embeds';
  import { boardInput } from './board-input';
  import { shownRuns, styleClass, textLines, type TextLink, type TextRun } from './board-text';
  import { taskAppearance } from './tasks';
  import { measureText, type BoardSession } from './board-session.svelte';

  let { session, mod, embeds, completion }: { session: BoardSession; mod: string; embeds: BoardEmbeds; completion?: CompletionSource } = $props();
  const textSize = 20, strokeSize = 4, dragDistance = 3, minZoom = .1, maxZoom = 4;
  let pane: HTMLDivElement;
  let input: ReturnType<typeof boardInput> | undefined;
  // One text editor is always focused, so typing (including IME, dead keys and
  // paste) starts a text box wherever the pointer is.
  let editing = $state<string>();
  let placed = $state(false);
  let spot = $state.raw<{ x: number; y: number }>();
  let live = $state.raw<BoardStroke>();
  let press: { id: number; x: number; y: number; text?: string; offset?: number; link?: TextLink; task?: number; embed?: { id: string; at: number }; mode?: 'move' | 'marquee' | 'erase'; hit?: string; add?: boolean; before?: ReadonlySet<string>; moved?: boolean; grabbed?: boolean } | undefined;

  const tools = [
    { id: 'draw', label: 'Draw', hint: 'Draw', icon: Pencil },
    { id: 'select', label: 'Select', hint: 'Select and move (Shift-drag with any tool)', icon: MousePointer2 },
    { id: 'erase', label: 'Erase', hint: 'Erase drawing', icon: Eraser },
  ] as const;
  let tool = $state<(typeof tools)[number]['id']>('draw');
  let color = $state<BoardColor>('ink');
  let choosingColor = $state(false);
  let chosen = $state.raw<ReadonlySet<string>>(new Set());
  let erased = $state.raw<ReadonlySet<string>>(new Set());
  let marquee = $state.raw<{ x: number; y: number; width: number; height: number }>();
  let shift = $state.raw({ x: 0, y: 0 });
  const selected = $derived(session.items.filter(item => chosen.has(item.id)));

  const edited = $derived(session.items.find((item): item is BoardText => item.id === editing && item.type === 'text'));
  const caret = $derived(edited ?? { x: spot?.x ?? session.view.x + 80 / session.view.zoom, y: (spot?.y ?? session.view.y + 80 / session.view.zoom) - textSize * lineHeight / 2 });

  export function focus() { input?.view.focus(); }

  function boardPoint(event: { clientX: number; clientY: number }) {
    const rect = pane.getBoundingClientRect();
    return { x: (event.clientX - rect.left) / session.view.zoom + session.view.x, y: (event.clientY - rect.top) / session.view.zoom + session.view.y };
  }

  function finish() {
    const item = edited;
    editing = undefined;
    placed = false;
    input?.load('');
    // Typing again without moving the pointer continues on the next line.
    if (item && !isBlank(item)) spot = { x: item.x, y: item.y + textBounds(item, measureText, session.previews).height + textSize * lineHeight / 2 };
    session.stopTyping();
  }

  function typed(text: string) {
    if (edited) session.type({ ...edited, text });
    else if (text) {
      chosen = new Set();
      editing = crypto.randomUUID();
      session.type({ id: editing, type: 'text', color, size: textSize, x: caret.x, y: caret.y, text });
    }
  }

  function editText(id: string, at: { x: number; y: number }, offset?: number) {
    const item = session.items.find(item => item.id === id);
    if (item?.type !== 'text') return;
    // Set the anchor on the formatted text, before its syntax appears and shifts it.
    input?.load(item.text, offset ?? textOffset(item, at.x, at.y, measureText, session.previews));
    editing = id;
    flushSync();
    focus();
  }

  function blurred() {
    // Switching to another app keeps unfinished text open, but not an empty box.
    if (document.hasFocus() || !edited || isBlank(edited)) finish();
  }

  /** The topmost item at a point. Ink lies over text. */
  function itemAt(at: { x: number; y: number }, target?: Element) {
    return session.items.filter(item => item.type === 'stroke' && strokeTouches(item, at, at, 6 / session.view.zoom)).at(-1)?.id
      ?? target?.closest<HTMLElement>('[data-board-text]')?.dataset.boardText;
  }

  function surround(a: { x: number; y: number }, b: { x: number; y: number }) {
    const box = { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
    marquee = box;
    // Text is measured on screen, since embeds size themselves.
    const texts = new Set([...pane.querySelectorAll<HTMLElement>('[data-board-text]')].filter(node => {
      const rect = node.getBoundingClientRect(), start = boardPoint({ clientX: rect.left, clientY: rect.top }), end = boardPoint({ clientX: rect.right, clientY: rect.bottom });
      return start.x <= box.x + box.width && end.x >= box.x && start.y <= box.y + box.height && end.y >= box.y;
    }).map(node => node.dataset.boardText));
    chosen = new Set([...press?.before ?? [], ...session.items.filter(item => item.type === 'stroke' ? strokeInside(item, box) : texts.has(item.id)).map(item => item.id)]);
  }

  function erase(from: { x: number; y: number }, to: { x: number; y: number }) {
    const hit = session.items.filter(item => item.type === 'stroke' && !erased.has(item.id) && strokeTouches(item, from, to, 8 / session.view.zoom));
    if (hit.length) erased = new Set([...erased, ...hit.map(item => item.id)]);
  }

  function chooseTool(next: typeof tool) {
    finish();
    tool = next;
    if (next !== 'select') chosen = new Set();
    focus();
  }

  /** Colour whatever is being edited or is selected, and everything drawn or typed next. */
  function chooseColor(next: BoardColor) {
    color = next;
    choosingColor = false;
    if (edited) { if (edited.color !== next) session.type({ ...edited, color: next }); }
    else if (selected.length) { if (selected.some(item => item.color !== next)) change(item => ({ ...item, color: next })); }
    else if (tool === 'erase') tool = 'draw';
    focus();
  }

  /** Change the magnification, keeping one point on screen still: the pointer, or the middle of the board. */
  function zoomTo(next: number, client?: { clientX: number; clientY: number }) {
    if (press) return;
    const rect = pane.getBoundingClientRect();
    const { x, y, zoom: old } = session.view;
    const zoom = Math.min(maxZoom, Math.max(minZoom, next));
    const left = client ? client.clientX - rect.left : rect.width / 2, top = client ? client.clientY - rect.top : rect.height / 2;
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
    const zoom = Math.max(minZoom, Math.min(1, (width - 80) / bounds.width, (height - 160) / bounds.height));
    session.view = { x: bounds.x + bounds.width / 2 - width / 2 / zoom, y: bounds.y + bounds.height / 2 - (height - 40) / 2 / zoom, zoom };
    if (!placed && !editing) spot = undefined;
  }

  function change(edit: (item: BoardItem) => BoardItem) {
    session.replace(session.items.map(item => chosen.has(item.id) ? edit(item) : item));
  }

  /** Keys that act on the selection. */
  function selectionKey(event: KeyboardEvent, primary: boolean) {
    const key = event.key.toLowerCase();
    if (primary && !event.altKey && !event.shiftKey && key === 'a') {
      tool = 'select';
      chosen = new Set(session.items.map(item => item.id));
      return true;
    }
    if (key === 'escape' && !primary && (selected.length || tool !== 'draw')) {
      if (selected.length) chosen = new Set(); else tool = 'draw';
      return true;
    }
    if (!selected.length) return false;
    if (primary && !event.altKey && !event.shiftKey && key === 'd') {
      const copies = selected.map(item => ({ ...moveItem(item, 24, 24), id: crypto.randomUUID() }));
      session.replace([...session.items, ...copies]);
      chosen = new Set(copies.map(item => item.id));
      return true;
    }
    if (primary || event.altKey) return false;
    if (key === 'backspace' || key === 'delete') {
      session.replace(session.items.filter(item => !chosen.has(item.id)));
      chosen = new Set();
      return true;
    }
    const step = event.shiftKey ? 10 : 1;
    const by = ({ arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, -step], arrowdown: [0, step] } as Record<string, [number, number]>)[key];
    if (by) change(item => moveItem(item, ...by));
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

  let clicked: { hit?: string; time: number } = { time: 0 };

  function down(event: PointerEvent) {
    const rubber = event.button === 5; // The other end of some pens.
    if (press || event.button !== 0 && !rubber || editing && event.target instanceof Node && input?.view.dom.contains(event.target)) return;
    const pen = event.pointerType === 'pen';
    const target = event.target instanceof Element ? event.target : undefined;
    const erasing = rubber || tool === 'erase';
    const block = pen && tool !== 'select' || erasing ? undefined : target?.closest<HTMLElement>('[data-board-embed]');
    // Pictures and diagrams are dragged. Rendered text is selected like any other.
    const embed = block?.dataset.object === undefined ? undefined : block;
    if (block && target?.closest(controls)) return;
    event.preventDefault();
    choosingColor = false;
    const primary = mod === '⌘' ? event.metaKey : event.ctrlKey;
    if (embed && primary) { embeds.open(embed.dataset.boardEmbed!); return; }
    const shown = erasing || pen && tool !== 'select' ? undefined : target?.closest('[data-run]');
    const run = shown ? shownRun.get(shown) : undefined;
    if (run?.link && primary) { finish(); embeds.follow(run.link, true); return; }
    const offset = block && !embed ? blockOffset(block, event) : undefined;
    finish();
    focus();
    const at = boardPoint(event);
    if (event.isTrusted) pane.setPointerCapture(event.pointerId);
    const hit = erasing ? undefined : itemAt(at, target);
    const held = !!hit && chosen.has(hit);
    if (erasing) {
      chosen = new Set();
      press = { id: event.pointerId, ...at, mode: 'erase' };
      erase(at, at);
      return;
    }
    if (tool === 'select' || event.shiftKey || held) {
      const add = event.shiftKey;
      const mode = hit && (held || !add) ? 'move' : 'marquee';
      if (!add && !held) chosen = new Set(hit ? [hit] : []);
      press = { id: event.pointerId, ...at, mode, hit, add, before: chosen };
      return;
    }
    chosen = new Set();
    const text = target?.closest<HTMLElement>('[data-board-text]')?.dataset.boardText;
    // A pen writes over text; a mouse or finger selects it.
    press = { id: event.pointerId, ...at, text: pen || embed ? undefined : text, offset, link: run?.link, task: run?.task?.at,
      embed: embed && text ? { id: text, at: Number(embed.dataset.end) } : undefined };
    // A link or checkbox acts on release, unless the pointer moves to select text.
    if (press.text && !press.link && press.task === undefined) editText(press.text, at, offset);
    if (pen) begin(event, at);
  }

  function begin(event: PointerEvent, at: { x: number; y: number }) {
    const pressure = event.pointerType === 'pen';
    live = { id: crypto.randomUUID(), type: 'stroke', color, size: strokeSize, pressure, points: [[at.x, at.y, pressure ? Math.min(1, event.pressure) : .5]] };
  }

  function move(event: PointerEvent) {
    if (!press) {
      if (!editing && !placed) spot = boardPoint(event);
      return;
    }
    if (event.pointerId !== press.id) return;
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
      if (press.mode === 'move') shift = { x: at.x - press.x, y: at.y - press.y };
      else surround(press, at);
      return;
    }
    if (!live) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < dragDistance / session.view.zoom) return;
      if (press.embed) {
        // Dragging a picture moves it rather than drawing over it.
        chosen = new Set([press.embed.id]);
        press = { ...press, mode: 'move', moved: true, grabbed: true };
        shift = { x: at.x - press.x, y: at.y - press.y };
        return;
      }
      if (press.text && !editing) editText(press.text, press, press.offset);
      press.moved = true;
      if (press.text) {
        const view = input?.view;
        view?.dispatch({ selection: { anchor: view.state.selection.main.anchor, head: view.posAtCoords({ x: event.clientX, y: event.clientY }, false) } });
        return;
      }
      begin(event, press);
    }
    const stroke = live!;
    const samples = event.getCoalescedEvents?.() ?? [];
    const points = (samples.length ? samples : [event]).map((sample): BoardPoint => {
      const { x, y } = boardPoint(sample);
      return [x, y, stroke.pressure ? Math.min(1, sample.pressure) : .5];
    });
    live = { ...stroke, points: [...stroke.points, ...points] };
  }

  function up(event: PointerEvent) {
    if (!press || event.pointerId !== press.id) return;
    const { x, y, text, embed, mode, hit, add, moved, grabbed, link, task } = press;
    press = undefined;
    if (mode) {
      const by = shift, gone = erased;
      shift = { x: 0, y: 0 };
      marquee = undefined;
      erased = new Set();
      spot = boardPoint(event);
      if (event.type === 'pointercancel') { if (grabbed) chosen = new Set(); return; }
      if (mode === 'erase') { if (gone.size) session.replace(session.items.filter(item => !gone.has(item.id))); }
      else if (moved) {
        if (mode === 'move') change(item => moveItem(item, by.x, by.y));
        if (grabbed) chosen = new Set();
      }
      else if (add && hit) {
        const next = new Set(chosen);
        if (!next.delete(hit)) next.add(hit);
        chosen = next;
      } else if (hit && event.timeStamp - clicked.time < 400 && clicked.hit === hit) {
        const item = session.items.find(item => item.id === hit);
        if (item?.type === 'text') {
          chosen = new Set();
          editText(hit, { x, y });
        }
      }
      clicked = { hit, time: event.timeStamp };
      return;
    }
    if (live) {
      session.add(live);
      live = undefined;
      spot = boardPoint(event);
    } else if (event.type === 'pointercancel') return;
    else if (text && !moved && link) embeds.follow(link, false);
    else if (text && !moved && task !== undefined) toggleTask(text, task);
    else if (embed) editText(embed.id, { x, y }, embed.at);
    else if (!text) { spot = { x, y }; placed = true; }
  }

  function history(redo: boolean) {
    finish();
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
    if (event.key === 'Escape' && choosingColor) {
      event.preventDefault();
      event.stopPropagation();
      choosingColor = false;
      return;
    }
    if ((mod === '⌘' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && /^[-_=+0]$/.test(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === '0') zoomTo(1); else zoomStep(/[=+]/.test(event.key));
      return;
    }
    if (event.key === 'Escape' && (editing || placed)) {
      event.preventDefault();
      event.stopPropagation();
      finish();
      return;
    }
    if (editing) return;
    if (event.key === 'Tab') {
      // With no text to indent, Tab reaches the toolbar, unless a click has just placed the caret.
      if (placed) event.preventDefault();
      event.stopPropagation();
      return;
    }
    const primary = mod === '⌘' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const key = event.key.toLowerCase();
    if (!press && selectionKey(event, primary)) {
      event.preventDefault();
      event.stopPropagation();
    } else if (primary && !event.altKey && (key === 'z' || key === 'y' && mod !== '⌘')) {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    } else if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
  }

  function wheel(event: WheelEvent) {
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
    const dy = past(caret.top, caret.bottom, rect.top + 16, rect.bottom - 80);
    const { x, y, zoom } = session.view;
    if (dx || dy) session.view = { x: x + dx / zoom, y: y + dy / zoom, zoom };
  }

  function textInput(node: HTMLElement) {
    const created = input = boardInput(node, typed, reveal, completion);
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

  const embedded = embedHost(untrack(() => embeds), (source, preview) => opened.embedShown(source, preview));
  const linkTitle = (link: TextLink) => 'web' in link ? link.web : 'tag' in link ? 'Find notes with this tag' : embeds.missing(link) ? 'Linked note not found' : 'Open linked note';
  const sized = (source: string) => /\|\s*\d+(?:x\d+)?\s*\]/i.test(source);

  // Embeds draw only what is in view, and can't tell that the board moved.
  $effect(() => {
    void session.view;
    for (const dom of pane.querySelectorAll<HTMLElement>('.board-embed .cm-editor')) EditorView.findFromDOM(dom)?.requestMeasure();
  });

  /** Where to put new content: a point on screen, or wherever typing would go. */
  export function insertionPoint(client?: { clientX: number; clientY: number }) {
    finish();
    return client ? boardPoint(client) : { x: caret.x, y: caret.y };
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
    if (!opened.shown) zoomToFit();
    opened.shown = true;
  });
  onDestroy(() => opened.stopTyping());
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (the text input inside is the keyboard target) -->
<div class="board" class:selecting={tool === 'select'} class:erasing={tool === 'erase'} bind:this={pane} use:pannable onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}>
  <div class="board-items" style:transform={`scale(${session.view.zoom}) translate(${-session.view.x}px, ${-session.view.y}px)`}>
    {#each session.items as item (item.id)}
      {#if item.type === 'text' && item.id !== editing}
        <div class="board-text" style:color={colorStyle(item.color)} class:chosen={chosen.has(item.id)} style:translate={chosen.has(item.id) ? `${shift.x}px ${shift.y}px` : undefined} data-board-text={item.id} style:left={`${item.x}px`} style:top={`${item.y}px`} style:font-size={`${item.size}px`}>
          {#each textLines(item) as line (line.from)}
            {#if line.embed}
              <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_static_element_interactions (only filters clicks meant for the board) -->
              <div class="board-embed editor-host" class:rich={line.rich} class:sized={!line.rich && sized(line.embed)} data-board-embed={line.embed} data-object={line.object ? '' : undefined} data-start={line.from} data-end={line.to}
                style:color={line.rich ? colorStyle(item.color) : undefined} style:--wb-editor-font-size={line.rich ? `${item.size}px` : undefined}
                onclickcapture={embedClick} use:embedded={{ source: line.embed, stamp: embeds.stamp(line.embed) }}></div>
            {:else}
            <div style:font-size={`${line.scale}em`} style:height={`${lineHeight}em`}>{#each shownRuns(line) as run (run.from)}{#if run.task}{@const look = taskAppearance(run.task.status)}<span class="bt-task" data-run role="img" aria-label={`Task: ${look.label}`} use:shows={run}>{run.text}<span class="wb-task-box" data-tone="box" data-filled={look.filled ? '' : undefined}><svg viewBox="0 0 24 24"><path d={look.path} /></svg></span></span>{:else if run.link}<span class={`bt-link ${styleClass(run.style)}`} class:missing={embeds.missing(run.link)} data-run title={linkTitle(run.link)} use:shows={run}>{run.text}</span>{:else}<span class={styleClass(run.style)}>{run.text}</span>{/if}{/each}</div>
            {/if}
          {/each}
        </div>
      {/if}
    {/each}
    <svg aria-hidden="true">
      {#each session.items as item (item.id)}{#if item.type === 'stroke'}<path d={strokePath(item)} style:fill={colorStyle(item.color)} class:erased={erased.has(item.id)}
        transform={chosen.has(item.id) ? `translate(${shift.x} ${shift.y})` : undefined} />{/if}{/each}
      {#if live}<path d={strokePath(live, false)} style:fill={colorStyle(live.color)} />{/if}
      {#each selected as item (item.id)}
        {#if item.type === 'stroke'}{@const box = boardBounds([item])!}<rect class="outline" x={box.x + shift.x} y={box.y + shift.y} width={box.width} height={box.height} rx="4" />{/if}
      {/each}
      {#if marquee}<rect class="marquee" {...marquee} />{/if}
    </svg>
    <div class="board-input" style:color={colorStyle(edited?.color ?? color)} class:idle={!editing && !placed} class:editing={!!editing} use:textInput onkeydowncapture={keydown} onfocusout={blurred}
      style:left={`${caret.x}px`} style:top={`${caret.y}px`} style:font-size={`${edited?.size ?? textSize}px`}></div>
  </div>
  {#if !session.items.length && !live && !placed}
    <p class="board-hint">Drag to draw. Start typing to add text, or drop in a file.</p>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
  <div class="board-tools glass" onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()}>
    {#each tools as option (option.id)}
      <button type="button" aria-label={option.label} title={option.hint} aria-pressed={tool === option.id} onclick={() => chooseTool(option.id)}><option.icon size={16} /></button>
    {/each}
    <button type="button" aria-label="Colour" title="Colour" aria-expanded={choosingColor} onclick={() => choosingColor = !choosingColor}>
      <span class="swatch" style:background={colorStyle(edited?.color ?? color)}></span></button>
    {#if choosingColor}
      <div class="palette glass" role="group" aria-label="Colours">
        {#each Object.entries(boardColors) as [name, { label }] (name)}
          <button type="button" aria-label={label} title={label} aria-pressed={(edited?.color ?? color) === name} onclick={() => chooseColor(name as BoardColor)}>
            <span class="swatch" style:background={colorStyle(name as BoardColor)}></span></button>
        {/each}
      </div>
    {/if}
    <span class="divider"></span>
    <button type="button" aria-label="Undo" title={`Undo (${mod} Z)`} disabled={!session.canUndo} onclick={() => history(false)}><Undo2 size={16} /></button>
    <button type="button" aria-label="Redo" title={`Redo (${mod} Shift Z)`} disabled={!session.canRedo} onclick={() => history(true)}><Redo2 size={16} /></button>
  </div>
  <!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
  <div class="board-tools zoom glass" onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()}>
    <button type="button" aria-label="Zoom out" title={`Zoom out (${mod} −)`} disabled={session.view.zoom <= minZoom} onclick={() => zoomStep(false)}><Minus size={15} /></button>
    <button type="button" class="percent" aria-label={session.view.zoom === 1 ? 'Zoom to fit' : 'Actual size'} title={session.view.zoom === 1 ? 'Zoom to fit' : `Actual size (${mod} 0)`}
      onclick={() => session.view.zoom === 1 ? zoomToFit() : zoomTo(1)}>{Math.round(session.view.zoom * 100)}%</button>
    <button type="button" aria-label="Zoom in" title={`Zoom in (${mod} +)`} disabled={session.view.zoom >= maxZoom} onclick={() => zoomStep(true)}><Plus size={15} /></button>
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
  .board { position: absolute; inset: 0; overflow: clip; touch-action: none; cursor: crosshair; user-select: none; -webkit-user-select: none; }
  .board-items { position: absolute; inset: 0 auto auto 0; width: 0; height: 0; transform-origin: 0 0; }
  .board-items > svg { position: absolute; width: 1px; height: 1px; overflow: visible; pointer-events: none; }
  .board-text, .board-input { position: absolute; margin: 0; padding: 0; border: 0; font-family: var(--font); line-height: 1.35; letter-spacing: normal; white-space: pre; }
  .board-text { cursor: text; }
  .board.selecting, .board.selecting .board-text { cursor: default; }
  .board.erasing, .board.erasing :global(*) { cursor: cell; }
  .board-text.chosen { outline: 1.5px solid var(--ring); outline-offset: 4px; border-radius: 3px; cursor: move; }
  path.erased { opacity: .25; }
  .outline { fill: none; stroke: var(--ring); stroke-width: 1.5; vector-effect: non-scaling-stroke; }
  .marquee { fill: var(--teal-wash); stroke: var(--ring); vector-effect: non-scaling-stroke; }
  .board-tools button[aria-pressed='true'] { background: var(--teal-wash); color: var(--teal); }
  .divider { width: 1px; margin: 4px; background: var(--line); }
  .board-embed { --wb-editor-font-size: 16px; width: max-content; max-width: 640px; padding-block: 4px; color: var(--ink); white-space: normal; cursor: default; }
  .board-embed.sized { max-width: none; }
  .board-embed.rich { max-width: 800px; padding-block: 0; cursor: text; }
  .board-embed.rich[data-object] { cursor: default; }
  .board-embed.rich :global(.cm-scroller) { line-height: 1.35; }
  .board-embed.rich :global(.wb-rendered-divider) { min-width: 320px; }
  .board-embed.rich :global(.wb-fenced-mermaid img) { width: var(--wb-diagram-width, auto); max-width: 800px; max-height: none; }
  /* CodeMirror keeps an empty line on each side of a block; notes need them for the caret, boards don't. */
  .board-embed.rich :global(.cm-content:has(> .wb-rendered) > .cm-line:is(:first-child, :last-child):has(> br:only-child)) { height: 0; overflow: hidden; }
  .board-embed.rich :global(.wb-code-line:has(> .wb-code-fence)) { line-height: .7; }
  .board-embed.rich :global(:is(.wb-list-fold, .wb-heading-fold)) { pointer-events: none; }
  /* Pictures keep their own colours here instead of blending into the paper. */
  .board-embed :global(.wb-image-appearance) { background: none !important; }
  .board-embed :global(.wb-image-appearance > img) { mix-blend-mode: normal; filter: none; }
  .board-embed :global(.wb-image-invert > img) { filter: var(--wb-image-inversion); }
  .board-embed :global(.cm-editor > .cm-scroller > .cm-content) { min-height: 0; max-width: none; padding: 0; }
  .board-embed :global(.cm-scroller) { max-height: none !important; overflow: visible !important; }
  .board-embed :global(:is(.wb-note-embed, .wb-attachment)) { margin-block: 0; background: var(--paper); }
  .board-embed.sized :global(.wb-image img) { max-width: none; max-height: none; }
  .board-embed :global(.wb-pdf-scroll) { width: 480px; max-height: none !important; }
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
  .board-text .bt-link { cursor: pointer; }
  .bt-link.missing { opacity: .75; }
  .bt-task { position: relative; cursor: pointer; -webkit-text-fill-color: transparent; }
  .bt-task .wb-task-box { --task-box-size: .95em; position: absolute; inset: 50% auto auto 0; translate: 0 -50%; }
  .board :global(.bt-mark) { color: var(--faint); }
  .board-input:not(.editing), .board-input:not(.editing) :global(*) { pointer-events: none; }
  .board-input.editing { user-select: text; -webkit-user-select: text; cursor: text; }
  .board-input.idle { opacity: 0; }
  .board-hint { position: absolute; inset: 45% 0 auto; margin: 0; text-align: center; color: var(--faint); font-size: 14px; pointer-events: none; }
  .board-tools { position: absolute; bottom: 20px; left: 50%; translate: -50%; display: flex; gap: 2px; padding: 4px; border-radius: 12px; cursor: default; }
  .board-tools button { display: grid; place-items: center; width: 32px; height: 28px; border-radius: 8px; color: var(--muted); }
  .board-tools.zoom { left: 20px; translate: none; }
  .board-tools.zoom button { width: 26px; }
  .board-tools.zoom .percent { width: 44px; font-size: 12px; font-variant-numeric: tabular-nums; }
  .swatch { width: 16px; height: 16px; border-radius: 50%; }
  .palette { position: absolute; bottom: calc(100% + 8px); left: 50%; translate: -50%; display: flex; gap: 2px; padding: 4px; border-radius: 12px; }
  .board-tools button:enabled:hover { background: var(--teal-wash); color: var(--ink); }
  .board-problem { position: absolute; inset: 12px 12px auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: fit-content; max-width: calc(100% - 24px); margin-inline: auto; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--raised); color: var(--danger); cursor: default; }
  .board-problem button { padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; color: var(--ink); }
</style>
