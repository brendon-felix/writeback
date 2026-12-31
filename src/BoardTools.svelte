<script lang="ts">
  import { Check, Eraser, Grid3x3, LayoutTemplate, Lock, MousePointer2, MoveLeft, MoveRight, Pencil, Redo2, Type, Undo2 } from 'lucide-svelte';
  import { boardColors, colorStyle, inkPatterns, lineRoutes, shapeKinds, type BoardColor, type InkPattern, type LineRoute, type ShapeKind } from './board';
  import { angleStep, gridKinds, gridStyles } from './board-grid';
  import { shapeLabels } from './board-menu';
  import { tip, tooltips } from './board-tooltip';
  import { defaultSize, thicknesses, type BoardOptions, type BoardTool } from './board-options';

  let { tool, kept, arrow, options, mixed, selectionMenu, color, wordy, mod, canUndo, canRedo, onFocus, onTool, onKeep, onOption, onColor, onUndo, onRedo, onTemplate }: {
    tool: BoardTool; /** Whether the tool stays on after placing something. */ kept: boolean; /** Whether lines have an arrow at either end. */ arrow: boolean; options: BoardOptions; mixed: ReadonlySet<string>; selectionMenu?: Popover; color: BoardColor; /** Only text is selected, which has a colour but no ink. */ wordy: boolean; mod: string; canUndo: boolean; canRedo: boolean;
    /** Return the focus to the board. */ onFocus(): void; onTool(tool: BoardTool | 'arrow'): void; onKeep(tool: BoardTool): void; onOption(patch: Partial<BoardOptions>, gesture?: object): void; onColor(color: BoardColor): void;
    onUndo(): void; onRedo(): void; onTemplate?(): void;
  } = $props();

  type Popover = 'line' | 'shape' | 'style' | 'grid';
  const routeLabels: Record<LineRoute, string> = { straight: 'Straight', elbow: 'Elbow', curve: 'Curve' };
  const routePaths: Record<LineRoute, string> = { straight: 'M4 19 20 5', elbow: 'M3 19h9V5h9', curve: 'M3 19C14 19 10 5 21 5' };
  const shapePaths: Record<ShapeKind, string> = {
    rectangle: 'M3 5h18v14H3Z',
    rounded: 'M9 5h6a6 6 0 0 1 6 6v2a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6v-2a6 6 0 0 1 6-6Z',
    ellipse: 'M2 12a10 7.5 0 1 0 20 0a10 7.5 0 1 0-20 0Z',
    diamond: 'M12 2 22 12 12 22 2 12Z',
    triangle: 'M12 4 22 20H2Z',
  };
  const gridLabels = { square: 'Square', isometric: 'Isometric', lines: 'Lines', dots: 'Dots' } as const;
  const edge = 12, gap = 8;
  const patternLabels: Record<InkPattern, string> = { solid: 'Solid', dashed: 'Dashed', dotted: 'Dotted' };
  /** How thick the sample on the button is, which has no room for the real size of most. */
  const weight = $derived(Math.min(options.pattern === 'solid' ? 5.5 : 2.6, 1.3 + Math.sqrt(options.size) * .5));
  /** Whole dashes or dots along the sample, as shares of its length. */
  const sampleDashes = $derived(options.pattern === 'solid' ? undefined : options.pattern === 'dashed' ? '20 20' : `.01 ${100 / Math.round(15 / weight) - .01}`);
  /** The step nearest to a thickness, which another app may have chosen. */
  const step = $derived(thicknesses.reduce<number>((best, size, i) => Math.abs(size - options.size) < Math.abs(thicknesses[best] - options.size) ? i : best, 0));
  const shownSize = $derived(mixed.has('size') ? 'Mixed' : `${options.size} px`);

  let root: HTMLDivElement;
  let anchor: HTMLElement | undefined;
  /** The drag of the slider under way. */
  let sliding: object | undefined;
  let open = $state<Popover>();
  // A menu opened by hand comes before the selection's own, which stays until the selection goes.
  const menu = $derived(open ?? selectionMenu);
  const alt = $derived(mod === '⌘' ? '⌥' : 'Alt');

  /** Close any open popover. Returns whether one was open. */
  export function close(): boolean {
    const was = !!open;
    open = undefined;
    return was;
  }

  // A shortcut can change the tool while its popover is open.
  $effect(() => { if ((open === 'line' || open === 'shape') && open !== tool) open = undefined; });

  function toggle(name: Popover, event: MouseEvent) {
    anchor = event.currentTarget as HTMLElement;
    open = open === name ? undefined : name;
  }

  function choose(next: 'line' | 'shape', event: MouseEvent) {
    if (tool !== next) {
      // Lines keep the arrows they last had.
      onTool(next === 'line' && arrow ? 'arrow' : next);
      open = undefined;
    }
    toggle(next, event);
  }

  function pick(next: BoardTool) {
    open = undefined;
    onTool(next);
  }

  /** For the tools that place one item at a time: how to keep them on, or that they are. */
  function keeps(name: BoardTool, label: string, ...keys: string[]) {
    const on = kept && tool === name;
    return { ...tip(on ? `${label}, on until you press Esc` : `${label}, or double-click to keep it on`, ...keys),
      'aria-description': on ? 'Stays on until you press Escape' : undefined, ondblclick: () => { open = undefined; onKeep(name); } };
  }

  const slide = (event: Event) => onOption({ size: thicknesses[Number((event.currentTarget as HTMLInputElement).value)] }, sliding);

  function slid(event: PointerEvent) {
    // A press on the thumb changes nothing by itself, but should still even out a mixed selection.
    if (mixed.has('size')) slide(event);
    sliding = undefined;
    onFocus();
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    anchor?.focus();
    open = undefined;
  }

  /** Centre a popover over its button, but keep it inside the pane. */
  function place(node: HTMLElement, name: Popover) {
    const pane = root.parentElement!;
    const update = () => {
      const covered = parseFloat(getComputedStyle(pane).paddingTop) || 0; // By the titlebar.
      const around = pane.getBoundingClientRect(), bar = root.getBoundingClientRect(), button = root.querySelector(`[data-menu=${name}]`)!.getBoundingClientRect();
      node.style.maxWidth = `${Math.max(0, around.width - edge * 2)}px`;
      node.style.maxHeight = `${Math.max(0, bar.top - around.top - covered - gap - edge)}px`;
      const width = node.offsetWidth;
      const left = Math.max(around.left + edge, Math.min(around.right - edge - width, button.left + button.width / 2 - width / 2));
      node.style.left = `${left - bar.left}px`;
    };
    // The board pans on every wheel event, which would stop a tall popover from scrolling.
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey && node.scrollHeight > node.clientHeight) event.stopPropagation();
    };
    update();
    const observer = new ResizeObserver(update);
    for (const target of [pane, root, node]) observer.observe(target);
    node.addEventListener('wheel', wheel, { passive: true });
    return { destroy: () => { observer.disconnect(); node.removeEventListener('wheel', wheel); } };
  }
</script>

{#snippet glyph(d: string, filled = false)}
  <svg width="16" height="16" viewBox="0 0 24 24" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path {d} /></svg>
{/snippet}

{#snippet lock(name: BoardTool)}
  {#if kept && tool === name}<span class="lock"><Lock size={9} strokeWidth={3} aria-hidden="true" /></span>{/if}
{/snippet}

{#snippet check(label: string, hint: string, on: boolean, change: () => void)}
  <button type="button" class="row" role="switch" aria-label={label} aria-checked={on} onclick={change}>
    <span class="mark">{#if on}<Check size={14} />{/if}</span><span class="name">{label}</span>{#if hint}<kbd>{hint}</kbd>{/if}
  </button>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
<div class="board-tools" bind:this={root} use:tooltips onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()} onkeydown={keydown}>
  <!-- Popovers sit beside the bar, not in it: glass inside glass can't blur the board. -->
  <div class="bar glass">
    <button type="button" class="tool" aria-label="Select" {...tip('Select and move', 'V')} aria-pressed={tool === 'select'} onclick={() => pick('select')}><MousePointer2 size={16} /></button>
    <button type="button" class="tool" aria-label="Pen" {...tip('Pen, or hold Shift for a straight line', 'P')} aria-pressed={tool === 'draw'} onclick={() => pick('draw')}><Pencil size={16} /></button>
    <button type="button" class="tool" aria-label="Text" {...keeps('text', 'Text', 'T')} aria-pressed={tool === 'text'} onclick={() => pick('text')}><Type size={16} />{@render lock('text')}</button>
    <button type="button" class="tool" aria-label="Line or arrow" {...keeps('line', 'Line or arrow', 'L', 'A')} aria-pressed={tool === 'line'} data-menu="line" aria-expanded={menu === 'line'} onclick={event => choose('line', event)}>{@render glyph('M3 13 13 3M9 21 21 9M13 9h8v8')}{@render lock('line')}</button>
    <button type="button" class="tool" aria-label="Shape" {...keeps('shape', 'Shape', 'S')} aria-pressed={tool === 'shape'} data-menu="shape" aria-expanded={menu === 'shape'} onclick={event => choose('shape', event)}>{@render glyph(shapePaths[options.shape])}{@render lock('shape')}</button>
    <button type="button" class="tool" aria-label="Erase" {...tip('Erase', 'E')} aria-pressed={tool === 'erase'} onclick={() => pick('erase')}><Eraser size={16} /></button>
    <span class="divider"></span>
    <button type="button" class="tool sample" aria-label="Colour and stroke" {...tip('Colour and stroke', '1–6', '[', ']')} data-menu="style" aria-expanded={menu === 'style'} onclick={event => toggle('style', event)}>
      <svg width="30" height="16" viewBox="0 0 30 16" fill="none" stroke-width={weight} stroke-dasharray={sampleDashes} stroke-linecap="round" style:stroke={colorStyle(color)} aria-hidden="true"><path pathLength="100" d="M3 9.5C8 5.5 11.5 6.3 15 8S22 10.5 27 6.5" /></svg></button>
    <span class="divider"></span>
    <button type="button" class="tool" aria-label="Grid" {...tip('Grid and snapping', `${mod} '`)} aria-pressed={options.grid} data-menu="grid" aria-expanded={menu === 'grid'} onclick={event => toggle('grid', event)}><Grid3x3 size={16} /></button>
    {#if onTemplate}<button type="button" class="tool" aria-label="Insert template" {...tip('Insert template', `${alt} T`)} onclick={() => { open = undefined; onTemplate(); }}><LayoutTemplate size={16} /></button>{/if}
    <span class="divider"></span>
    <button type="button" class="tool" aria-label="Undo" {...tip('Undo', `${mod} Z`)} disabled={!canUndo} onclick={() => { open = undefined; onUndo(); }}><Undo2 size={16} /></button>
    <button type="button" class="tool" aria-label="Redo" {...tip('Redo', `${mod} Shift Z`)} disabled={!canRedo} onclick={() => { open = undefined; onRedo(); }}><Redo2 size={16} /></button>
  </div>

  {#if menu === 'line'}
    <div class="popover palette glass" role="group" aria-label="Line options" use:place={'line'}>
      {#each lineRoutes as route (route)}
        <button type="button" class="tool" aria-label={routeLabels[route]} {...tip(routeLabels[route])} aria-pressed={!mixed.has('route') && options.route === route} onclick={() => onOption({ route })}>{@render glyph(routePaths[route])}</button>
      {/each}
      <span class="divider"></span>
      <button type="button" class="tool" aria-label="Arrow at start" {...tip('Arrow at start')} aria-pressed={mixed.has('tail') ? 'mixed' : options.tail} onclick={() => onOption({ tail: !options.tail })}><MoveLeft size={16} /></button>
      <button type="button" class="tool" aria-label="Arrow at end" {...tip('Arrow at end')} aria-pressed={mixed.has('head') ? 'mixed' : options.head} onclick={() => onOption({ head: !options.head })}><MoveRight size={16} /></button>
    </div>
  {:else if menu === 'shape'}
    <div class="popover palette glass" role="group" aria-label="Shape options" use:place={'shape'}>
      {#each shapeKinds as shape (shape)}
        <button type="button" class="tool" aria-label={shapeLabels[shape]} {...tip(shapeLabels[shape], ...(shape === 'rectangle' ? ['R'] : shape === 'ellipse' ? ['O'] : []))} aria-pressed={!mixed.has('shape') && options.shape === shape} onclick={() => onOption({ shape })}>{@render glyph(shapePaths[shape])}</button>
      {/each}
      <span class="divider"></span>
      <button type="button" class="tool" aria-label="Fill" {...tip('Fill')} aria-pressed={mixed.has('filled') ? 'mixed' : options.filled} onclick={() => onOption({ filled: !options.filled })}>{@render glyph(shapePaths[options.shape], true)}</button>
    </div>
  {:else if menu === 'style'}
    <div class="popover style glass" role="group" aria-label="Colour and stroke" use:place={'style'}>
      {#if !wordy}
        <div class="slider">
          <!-- The bar keeps the focus on the board by cancelling presses, which would stop this from dragging. -->
          <input type="range" min="0" max={thicknesses.length - 1} step="1" value={step} aria-label="Thickness" aria-valuetext={shownSize} {...tip('Thickness', '[', ']')}
            onmousedown={event => event.stopPropagation()} onpointerdown={() => { sliding = {}; }} onpointerup={slid} onpointercancel={slid} oninput={slide} />
          <button type="button" class="size" aria-label="Reset thickness" {...tip(`Reset to ${defaultSize} px`)} onclick={() => { onOption({ size: defaultSize }); onFocus(); }}>{shownSize}</button>
        </div>
        <div class="choices" role="group" aria-label="Stroke">
          {#each inkPatterns as pattern (pattern)}
            <button type="button" class="tool" aria-label={patternLabels[pattern]} {...tip(patternLabels[pattern])} aria-pressed={!mixed.has('pattern') && options.pattern === pattern} onclick={() => onOption({ pattern })}>
              <svg width="42" height="16" viewBox="0 0 42 16" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-dasharray={pattern === 'solid' ? undefined : pattern === 'dotted' ? '.01 7.6' : '7 8.5'} aria-hidden="true"><path d="M2 8h38.1" /></svg></button>
          {/each}
        </div>
      {/if}
      <div class="choices" role="group" aria-label="Colours">
        {#each Object.entries(boardColors) as [name, { label }], i (name)}
          <button type="button" class="tool" aria-label={label} {...tip(label, `${i + 1}`)} aria-pressed={!mixed.has('color') && color === name} onclick={() => onColor(name as BoardColor)}>
            <span class="swatch" style:background={colorStyle(name as BoardColor)}></span></button>
        {/each}
      </div>
    </div>
  {:else if menu === 'grid'}
    <div class="popover menu legible" role="group" aria-label="Grid options" use:place={'grid'}>
      {@render check('Show grid', `${mod} '`, options.grid, () => onOption({ grid: !options.grid }))}
      {@render check('Snap to grid', `${mod} Shift '`, options.snap, () => onOption({ snap: !options.snap }))}
      <div class="segments" role="group" aria-label="Grid style">
        {#each gridStyles as gridStyle (gridStyle)}
          <button type="button" aria-pressed={options.gridStyle === gridStyle} onclick={() => onOption({ gridStyle })}>{gridLabels[gridStyle]}</button>
        {/each}
      </div>
      <div class="segments" role="group" aria-label="Grid type">
        {#each gridKinds as gridKind (gridKind)}
          <button type="button" aria-pressed={options.gridKind === gridKind} onclick={() => onOption({ gridKind })}>{gridLabels[gridKind]}</button>
        {/each}
      </div>
      {@render check(`Snap angles to ${angleStep}°`, '', options.snapAngle, () => onOption({ snapAngle: !options.snapAngle }))}
      {@render check('Alignment guides', '', options.guides, () => onOption({ guides: !options.guides }))}
      <p>Hold {mod === '⌘' ? '⌘' : 'Ctrl'} while dragging to ignore snapping.</p>
    </div>
  {/if}
</div>

<style>
  .board-tools { position: absolute; z-index: 1; bottom: 20px; left: 50%; translate: -50%; width: max-content; max-width: calc(100% - 24px); cursor: default; }
  .bar, .palette { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px; padding: 4px; border-radius: 12px; }
  .tool { position: relative; display: grid; place-items: center; width: 32px; height: 28px; border-radius: 8px; color: var(--muted); }
  button[aria-pressed='true'] { background: var(--teal-wash); color: var(--teal); }
  button[aria-pressed='mixed'] { box-shadow: inset 0 0 0 1px var(--ring); color: var(--teal); }
  button:enabled:hover { background: var(--teal-wash); color: var(--ink); }
  button[aria-pressed='true']:enabled:hover { background: color-mix(in srgb, var(--teal) 24%, transparent); color: var(--teal); }
  .lock { position: absolute; right: 1px; bottom: 1px; display: grid; place-items: center; width: 13px; height: 13px; border-radius: 50%; background: var(--teal); color: var(--paper); }
  .divider { width: 1px; margin: 4px; background: var(--line); }
  .swatch { width: 16px; height: 16px; border-radius: 50%; }
  .sample { width: 38px; }
  .style { display: grid; gap: 4px; padding: 6px; border-radius: 12px; }
  .choices { display: flex; gap: 2px; }
  .choices .tool { flex: 1 0 32px; }
  .slider { position: relative; display: flex; align-items: center; gap: 8px; padding-inline: 4px; }
  /* The track widens like the ink does. */
  .slider::before { content: ''; position: absolute; inset: 9px 64px 9px 8px; border-radius: 5px; background: color-mix(in srgb, var(--muted) 45%, transparent); clip-path: polygon(0 40%, 100% 0, 100% 100%, 0 60%); }
  .slider input { appearance: none; position: relative; flex: 1; min-width: 0; height: 28px; margin: 0; border-radius: 8px; background: none; touch-action: none; }
  .slider input::-webkit-slider-runnable-track { height: 16px; background: none; }
  .slider input::-webkit-slider-thumb { appearance: none; width: 16px; height: 16px; border: 2px solid var(--paper); border-radius: 50%; background: var(--teal); box-shadow: 0 1px 3px var(--shadow); }
  .size { flex: none; width: 48px; height: 24px; margin-inline-end: -4px; padding-inline-end: 4px; border-radius: 6px; color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; text-align: end; }
  .popover { position: absolute; bottom: calc(100% + 8px); left: 0; width: max-content; overflow: hidden auto; overscroll-behavior: contain; touch-action: pan-y; }
  .menu { min-width: 224px; padding: 6px; border-radius: 12px; font-size: 13px; }
  .row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 28px; padding: 0 8px 0 6px; border-radius: 7px; color: var(--ink); text-align: start; }
  .row:focus-visible, .segments button:focus-visible { outline-offset: -2px; }
  .mark { display: grid; place-items: center; flex: none; width: 16px; color: var(--teal); }
  .name { flex: 1; min-width: 0; }
  .row kbd { margin-inline-start: 16px; }
  .segments { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; margin: 6px 4px 4px; padding: 2px; border: 1px solid var(--line); border-radius: 8px; }
  .segments button { min-width: 0; min-height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; }
  .segments button[aria-pressed='false'] { color: var(--muted); }
  /* The note wraps to the menu instead of widening it. */
  .menu p { width: 0; min-width: calc(100% - 16px); margin: 6px 8px 4px; color: var(--faint); font-size: 11px; }
</style>
