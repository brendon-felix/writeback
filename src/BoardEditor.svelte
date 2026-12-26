<script lang="ts">
  import { flushSync, onDestroy, untrack } from 'svelte';
  import { Redo2, Undo2 } from 'lucide-svelte';
  import { isBlank, lineHeight, strokePath, textBounds, textOffset, type BoardPoint, type BoardStroke, type BoardText } from './board';
  import { boardInput } from './board-input';
  import { shownRuns, styleClass, textLines } from './board-text';
  import { measureText, type BoardSession } from './board-session.svelte';

  let { session, mod }: { session: BoardSession; mod: string } = $props();
  const textSize = 20, strokeSize = 4, dragDistance = 3;
  let pane: HTMLDivElement;
  let input: ReturnType<typeof boardInput> | undefined;
  // One text editor is always focused, so typing (including IME, dead keys and
  // paste) starts a text box wherever the pointer is.
  let editing = $state<string>();
  let placed = $state(false);
  let spot = $state.raw<{ x: number; y: number }>();
  let live = $state.raw<BoardStroke>();
  let press: { id: number; x: number; y: number; text?: string; moved?: boolean } | undefined;

  const edited = $derived(session.items.find((item): item is BoardText => item.id === editing && item.type === 'text'));
  const caret = $derived(edited ?? { x: spot?.x ?? session.view.x + 80, y: (spot?.y ?? session.view.y + 80) - textSize * lineHeight / 2 });

  export function focus() { input?.view.focus(); }

  function boardPoint(event: { clientX: number; clientY: number }) {
    const rect = pane.getBoundingClientRect();
    return { x: event.clientX - rect.left + session.view.x, y: event.clientY - rect.top + session.view.y };
  }

  function finish() {
    const item = edited;
    editing = undefined;
    placed = false;
    input?.load('');
    // Typing again without moving the pointer continues on the next line.
    if (item && !isBlank(item)) spot = { x: item.x, y: item.y + textBounds(item).height + textSize * lineHeight / 2 };
    session.stopTyping();
  }

  function typed(text: string) {
    if (edited) session.type({ ...edited, text });
    else if (text) {
      editing = crypto.randomUUID();
      session.type({ id: editing, type: 'text', color: 'ink', size: textSize, x: caret.x, y: caret.y, text });
    }
  }

  function editText(id: string, at: { x: number; y: number }) {
    const item = session.items.find(item => item.id === id);
    if (item?.type !== 'text') return;
    // Set the anchor on the formatted text, before its syntax appears and shifts it.
    input?.load(item.text, textOffset(item, at.x, at.y, measureText));
    editing = id;
    flushSync();
    focus();
  }

  function blurred() {
    // Switching to another app keeps unfinished text open, but not an empty box.
    if (document.hasFocus() || !edited || isBlank(edited)) finish();
  }

  function down(event: PointerEvent) {
    if (press || event.button !== 0 || editing && event.target instanceof Node && input?.view.dom.contains(event.target)) return;
    event.preventDefault();
    finish();
    focus();
    const at = boardPoint(event);
    const text = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-board-text]')?.dataset.boardText : undefined;
    // A pen writes over text; a mouse or finger selects it.
    press = { id: event.pointerId, ...at, text: event.pointerType === 'pen' ? undefined : text };
    if (press.text) editText(press.text, at);
    if (event.isTrusted) pane.setPointerCapture(event.pointerId);
    if (event.pointerType === 'pen') begin(event, at);
  }

  function begin(event: PointerEvent, at: { x: number; y: number }) {
    const pressure = event.pointerType === 'pen';
    live = { id: crypto.randomUUID(), type: 'stroke', color: 'ink', size: strokeSize, pressure, points: [[at.x, at.y, pressure ? Math.min(1, event.pressure) : .5]] };
  }

  function move(event: PointerEvent) {
    if (!press) {
      if (!editing && !placed) spot = boardPoint(event);
      return;
    }
    if (event.pointerId !== press.id) return;
    const at = boardPoint(event);
    if (!live) {
      if (!press.moved && Math.hypot(at.x - press.x, at.y - press.y) < dragDistance) return;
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
    const { x, y, text } = press;
    press = undefined;
    if (live) {
      session.add(live);
      live = undefined;
      spot = boardPoint(event);
    } else if (event.type === 'pointercancel') return;
    else if (!text) { spot = { x, y }; placed = true; }
  }

  function history(redo: boolean) {
    finish();
    if (redo) session.redo(); else session.undo();
    focus();
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'Escape' && (editing || placed)) {
      event.preventDefault();
      event.stopPropagation();
      finish();
      return;
    }
    if (editing) return;
    const primary = mod === '⌘' ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const key = event.key.toLowerCase();
    if (primary && !event.altKey && (key === 'z' || key === 'y' && mod !== '⌘')) {
      event.preventDefault();
      history(key === 'y' || event.shiftKey);
    } else if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
  }

  function wheel(event: WheelEvent) {
    event.preventDefault();
    if (event.ctrlKey || press) return;
    const scale = event.deltaMode === 1 ? 20 : 1;
    const dx = event.deltaX * scale, dy = event.deltaY * scale;
    session.view = { x: session.view.x + dx, y: session.view.y + dy };
    if (spot && !placed && !editing) spot = { x: spot.x + dx, y: spot.y + dy };
  }

  /** Pan just enough to keep the caret in view, clear of the toolbar. */
  function reveal(caret: { left: number; top: number; bottom: number }) {
    if (!editing || press) return;
    const rect = pane.getBoundingClientRect();
    const past = (start: number, end: number, low: number, high: number) => start < low ? start - low : Math.max(0, end - high);
    const dx = past(caret.left, caret.left, rect.left + 24, rect.right - 48);
    const dy = past(caret.top, caret.bottom, rect.top + 16, rect.bottom - 80);
    if (dx || dy) session.view = { x: session.view.x + dx, y: session.view.y + dy };
  }

  function textInput(node: HTMLElement) {
    const created = input = boardInput(node, typed, reveal);
    return { destroy: () => { input = undefined; created.view.destroy(); } };
  }

  // Svelte's wheel handlers are passive; panning must stop the page's own scrolling.
  function pannable(node: HTMLElement) {
    node.addEventListener('wheel', wheel, { passive: false });
    return { destroy: () => node.removeEventListener('wheel', wheel) };
  }

  // The prop is already empty when the tab closes. A mounted editor keeps one session.
  const opened = untrack(() => session);
  onDestroy(() => opened.stopTyping());
</script>

<!-- svelte-ignore a11y_no_static_element_interactions (the text input inside is the keyboard target) -->
<div class="board" bind:this={pane} use:pannable onpointerdown={down} onpointermove={move} onpointerup={up} onpointercancel={up}>
  <div class="board-items" style:transform={`translate(${-session.view.x}px, ${-session.view.y}px)`}>
    <svg aria-hidden="true">
      {#each session.items as item (item.id)}{#if item.type === 'stroke'}<path d={strokePath(item)} />{/if}{/each}
      {#if live}<path d={strokePath(live, false)} />{/if}
    </svg>
    {#each session.items as item (item.id)}
      {#if item.type === 'text' && item.id !== editing}
        <div class="board-text" data-board-text={item.id} style:left={`${item.x}px`} style:top={`${item.y}px`} style:font-size={`${item.size}px`}>
          {#each textLines(item) as line (line.from)}
            <div style:font-size={`${line.scale}em`} style:height={`${lineHeight}em`}>{#each shownRuns(line) as run (run.from)}<span class={styleClass(run.style)}>{run.text}</span>{/each}</div>
          {/each}
        </div>
      {/if}
    {/each}
    <div class="board-input" class:idle={!editing && !placed} class:editing={!!editing} use:textInput onkeydowncapture={keydown} onfocusout={blurred}
      style:left={`${caret.x}px`} style:top={`${caret.y}px`} style:font-size={`${edited?.size ?? textSize}px`}></div>
  </div>
  {#if !session.items.length && !live && !placed}
    <p class="board-hint">Drag to draw. Start typing to add text.</p>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
  <div class="board-tools glass" onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()}>
    <button type="button" aria-label="Undo" title={`Undo (${mod} Z)`} disabled={!session.canUndo} onclick={() => history(false)}><Undo2 size={16} /></button>
    <button type="button" aria-label="Redo" title={`Redo (${mod} Shift Z)`} disabled={!session.canRedo} onclick={() => history(true)}><Redo2 size={16} /></button>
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
  .board-items { position: absolute; inset: 0 auto auto 0; width: 0; height: 0; }
  svg { position: absolute; width: 1px; height: 1px; overflow: visible; fill: var(--ink); pointer-events: none; }
  .board-text, .board-input { position: absolute; margin: 0; padding: 0; border: 0; color: var(--ink); font-family: var(--font); line-height: 1.35; letter-spacing: normal; white-space: pre; }
  .board-text { cursor: text; }
  .board-input { width: max-content; }
  .board-input :global(::selection) { background: var(--selection-fill); }
  .board :global(.bt-bold) { font-weight: 700; }
  .board :global(.bt-italic) { font-style: italic; }
  .board :global(.bt-strike) { text-decoration: line-through; }
  .board :global(.bt-code) { font-family: var(--mono); font-size: .9em; line-height: 0; }
  .board :global(.bt-highlight) { border-radius: 3px; background: light-dark(#f3d98b, #6b5523); }
  .board :global(.bt-mark) { color: var(--faint); }
  .board-input:not(.editing), .board-input:not(.editing) :global(*) { pointer-events: none; }
  .board-input.editing { user-select: text; -webkit-user-select: text; cursor: text; }
  .board-input.idle { opacity: 0; }
  .board-hint { position: absolute; inset: 45% 0 auto; margin: 0; text-align: center; color: var(--faint); font-size: 14px; pointer-events: none; }
  .board-tools { position: absolute; bottom: 20px; left: 50%; translate: -50%; display: flex; gap: 2px; padding: 4px; border-radius: 12px; cursor: default; }
  .board-tools button { display: grid; place-items: center; width: 32px; height: 28px; border-radius: 8px; color: var(--muted); }
  .board-tools button:enabled:hover { background: var(--teal-wash); color: var(--ink); }
  .board-problem { position: absolute; inset: 12px 12px auto; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; width: fit-content; max-width: calc(100% - 24px); margin-inline: auto; padding: 8px 12px; border: 1px solid var(--line); border-radius: 8px; background: var(--raised); color: var(--danger); cursor: default; }
  .board-problem button { padding: 4px 8px; border: 1px solid var(--line); border-radius: 6px; color: var(--ink); }
</style>
