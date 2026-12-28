<script lang="ts">
  import { Check, Eraser, Grid3x3, MousePointer2, MoveLeft, MoveRight, MoveUpRight, Pencil, Redo2, Undo2 } from 'lucide-svelte';
  import { boardColors, colorStyle, lineRoutes, shapeKinds, type BoardColor, type LineRoute, type ShapeKind } from './board';
  import { angleModes, gridKinds, type AngleMode } from './board-grid';
  import { shapeLabels } from './board-menu';
  import { tip, tooltips } from './board-tooltip';
  import { thicknesses, type BoardOptions, type BoardTool } from './board-options';

  let { tool, arrow, options, mixed, selectionMenu, color, mod, canUndo, canRedo, onTool, onOption, onColor, onUndo, onRedo }: {
    tool: BoardTool; /** Whether lines have an arrow at either end. */ arrow: boolean; options: BoardOptions; mixed: ReadonlySet<string>; selectionMenu?: Popover; color: BoardColor; mod: string; canUndo: boolean; canRedo: boolean;
    onTool(tool: BoardTool | 'arrow'): void; onOption(patch: Partial<BoardOptions>): void; onColor(color: BoardColor): void;
    onUndo(): void; onRedo(): void;
  } = $props();

  type Popover = 'line' | 'shape' | 'colour' | 'thickness' | 'grid';
  const routeLabels: Record<LineRoute, string> = { straight: 'Straight', elbow: 'Elbow', curve: 'Curve' };
  const routePaths: Record<LineRoute, string> = { straight: 'M4 19 20 5', elbow: 'M3 19h9V5h9', curve: 'M3 19C14 19 10 5 21 5' };
  const shapePaths: Record<ShapeKind, string> = {
    rectangle: 'M3 5h18v14H3Z',
    rounded: 'M9 5h6a6 6 0 0 1 6 6v2a6 6 0 0 1-6 6H9a6 6 0 0 1-6-6v-2a6 6 0 0 1 6-6Z',
    ellipse: 'M2 12a10 7.5 0 1 0 20 0a10 7.5 0 1 0-20 0Z',
    diamond: 'M12 2 22 12 12 22 2 12Z',
    triangle: 'M12 4 22 20H2Z',
  };
  const gridLabels = { square: 'Square', isometric: 'Isometric' } as const;
  const angles = Object.keys(angleModes) as AngleMode[];
  const edge = 12, gap = 8;

  let root: HTMLDivElement;
  let anchor: HTMLElement | undefined;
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

  function choose(next: 'line' | 'arrow' | 'shape', event: MouseEvent) {
    if (next === 'shape' ? tool !== next : tool !== 'line' || arrow !== (next === 'arrow')) {
      onTool(next);
      open = undefined;
    }
    toggle(next === 'arrow' ? 'line' : next, event);
  }

  function pick(next: BoardTool) {
    open = undefined;
    onTool(next);
  }

  function keydown(event: KeyboardEvent) {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    anchor?.focus();
    open = undefined;
  }

  function angleKey(event: KeyboardEvent) {
    const by = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
    if (!by) return;
    event.preventDefault();
    event.stopPropagation();
    const next = (angles.indexOf(options.angle) + by + angles.length) % angles.length;
    onOption({ angle: angles[next] });
    (event.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role=radio]')[next].focus();
  }

  /** Centre a popover over its button, but keep it inside the pane. */
  function place(node: HTMLElement, name: Popover) {
    const pane = root.parentElement!;
    const update = () => {
      const around = pane.getBoundingClientRect(), bar = root.getBoundingClientRect(), button = root.querySelector(`[data-menu=${name}]`)!.getBoundingClientRect();
      node.style.maxWidth = `${Math.max(0, around.width - edge * 2)}px`;
      node.style.maxHeight = `${Math.max(0, bar.top - around.top - gap - edge)}px`;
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

{#snippet check(label: string, hint: string, on: boolean, change: () => void)}
  <button type="button" class="row" role="switch" aria-label={label} aria-checked={on} onclick={change}>
    <span class="mark">{#if on}<Check size={14} />{/if}</span><span class="name">{label}</span><kbd>{hint}</kbd>
  </button>
{/snippet}

<!-- svelte-ignore a11y_no_static_element_interactions (keeps toolbar clicks off the canvas and the text focused) -->
<div class="board-tools" bind:this={root} use:tooltips onpointerdown={event => event.stopPropagation()} onmousedown={event => event.preventDefault()} onkeydown={keydown}>
  <!-- Popovers sit beside the bar, not in it: glass inside glass can't blur the board. -->
  <div class="bar glass">
    <button type="button" class="tool" aria-label="Draw" {...tip(`Draw, or hold ${alt} for a straight line`, `${alt} D`)} aria-pressed={tool === 'draw'} onclick={() => pick('draw')}><Pencil size={16} /></button>
    <!-- One menu serves both, centred on the pair so that it stays put when a line becomes an arrow. -->
    <span class="pair" data-menu="line">
      <button type="button" class="tool" aria-label="Line" {...tip('Line', `${alt} L`)} aria-pressed={tool === 'line' && !arrow} aria-expanded={menu === 'line' && !arrow} onclick={event => choose('line', event)}>{@render glyph(routePaths.straight)}</button>
      <button type="button" class="tool" aria-label="Arrow" {...tip('Arrow', `${alt} A`)} aria-pressed={tool === 'line' && arrow} aria-expanded={menu === 'line' && arrow} onclick={event => choose('arrow', event)}><MoveUpRight size={16} /></button>
    </span>
    <button type="button" class="tool" aria-label="Shape" {...tip('Shape', `${alt} S`)} aria-pressed={tool === 'shape'} data-menu="shape" aria-expanded={menu === 'shape'} onclick={event => choose('shape', event)}>{@render glyph(shapePaths[options.shape])}</button>
    <button type="button" class="tool" aria-label="Select" {...tip('Select and move, or Shift-drag with any tool', `${alt} V`)} aria-pressed={tool === 'select'} onclick={() => pick('select')}><MousePointer2 size={16} /></button>
    <button type="button" class="tool" aria-label="Erase" {...tip('Erase', `${alt} X`)} aria-pressed={tool === 'erase'} onclick={() => pick('erase')}><Eraser size={16} /></button>
    <span class="divider"></span>
    <button type="button" class="tool" aria-label="Colour" {...tip('Colour', `${alt} 1–6`)} data-menu="colour" aria-expanded={menu === 'colour'} onclick={event => toggle('colour', event)}>
      <span class="swatch" style:background={colorStyle(color)}></span></button>
    <button type="button" class="tool" aria-label="Thickness" {...tip('Thickness', `${alt} [`, `${alt} ]`)} data-menu="thickness" aria-expanded={menu === 'thickness'} onclick={event => toggle('thickness', event)}>
      <span class="weight" style:height={`${Math.min(8, options.size)}px`}></span></button>
    <span class="divider"></span>
    <button type="button" class="tool" aria-label="Grid" {...tip('Grid and snapping', `${mod} '`)} aria-pressed={options.grid} data-menu="grid" aria-expanded={menu === 'grid'} onclick={event => toggle('grid', event)}><Grid3x3 size={16} /></button>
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
        <button type="button" class="tool" aria-label={shapeLabels[shape]} {...tip(shapeLabels[shape], ...(shape === 'rectangle' ? [`${alt} R`] : shape === 'ellipse' ? [`${alt} O`] : []))} aria-pressed={!mixed.has('shape') && options.shape === shape} onclick={() => onOption({ shape })}>{@render glyph(shapePaths[shape])}</button>
      {/each}
      <span class="divider"></span>
      <button type="button" class="tool" aria-label="Fill" {...tip('Fill')} aria-pressed={mixed.has('filled') ? 'mixed' : options.filled} onclick={() => onOption({ filled: !options.filled })}>{@render glyph(shapePaths[options.shape], true)}</button>
    </div>
  {:else if menu === 'colour'}
    <div class="popover palette glass" role="group" aria-label="Colours" use:place={'colour'}>
      {#each Object.entries(boardColors) as [name, { label }], i (name)}
        <button type="button" class="tool" aria-label={label} {...tip(label, `${alt} ${i + 1}`)} aria-pressed={!mixed.has('color') && color === name} onclick={() => { open = undefined; onColor(name as BoardColor); }}>
          <span class="swatch" style:background={colorStyle(name as BoardColor)}></span></button>
      {/each}
    </div>
  {:else if menu === 'thickness'}
    <div class="popover palette glass" role="group" aria-label="Thickness" use:place={'thickness'}>
      {#each thicknesses as size (size)}
        <button type="button" class="tool" aria-label={`${size} px`} {...tip(`${size} px`)} aria-pressed={!mixed.has('size') && options.size === size} onclick={() => { open = undefined; onOption({ size }); }}>
          <span class="weight" style:height={`${Math.min(16, size)}px`}></span></button>
      {/each}
    </div>
  {:else if menu === 'grid'}
    <div class="popover menu legible" role="group" aria-label="Grid options" use:place={'grid'}>
      {@render check('Show grid', `${mod} '`, options.grid, () => onOption({ grid: !options.grid }))}
      {@render check('Snap to grid', `${mod} Shift '`, options.snap, () => onOption({ snap: !options.snap }))}
      <div class="segments" role="group" aria-label="Grid type">
        {#each gridKinds as gridKind (gridKind)}
          <button type="button" aria-pressed={options.gridKind === gridKind} onclick={() => onOption({ gridKind })}>{gridLabels[gridKind]}</button>
        {/each}
      </div>
      <div class="rule"></div>
      <div class="heading" aria-hidden="true">Line angle</div>
      <div role="radiogroup" aria-label="Line angle" tabindex="-1" onkeydown={angleKey}>
        {#each angles as angle (angle)}
          <button type="button" class="row" role="radio" aria-checked={options.angle === angle} tabindex={options.angle === angle ? 0 : -1} onclick={() => onOption({ angle })}>
            <span class="mark">{#if options.angle === angle}<span class="dot"></span>{/if}</span><span class="name">{angleModes[angle].label}</span>
          </button>
        {/each}
      </div>
      <p>Hold {mod === '⌘' ? '⌘' : 'Ctrl'} while dragging to ignore snapping.</p>
    </div>
  {/if}
</div>

<style>
  .board-tools { position: absolute; z-index: 1; bottom: 20px; left: 50%; translate: -50%; width: max-content; max-width: calc(100% - 24px); cursor: default; }
  .bar, .palette { display: flex; flex-wrap: wrap; justify-content: center; gap: 2px; padding: 4px; border-radius: 12px; }
  .pair { display: flex; gap: 2px; }
  .tool { display: grid; place-items: center; width: 32px; height: 28px; border-radius: 8px; color: var(--muted); }
  button[aria-pressed='true'] { background: var(--teal-wash); color: var(--teal); }
  button[aria-pressed='mixed'] { box-shadow: inset 0 0 0 1px var(--ring); color: var(--teal); }
  button:enabled:hover { background: var(--teal-wash); color: var(--ink); }
  button[aria-pressed='true']:enabled:hover { background: color-mix(in srgb, var(--teal) 24%, transparent); color: var(--teal); }
  .divider { width: 1px; margin: 4px; background: var(--line); }
  .swatch { width: 16px; height: 16px; border-radius: 50%; }
  .weight { width: 18px; border-radius: 3px; background: currentColor; }
  .palette .weight { width: 24px; }
  .popover { position: absolute; bottom: calc(100% + 8px); left: 0; width: max-content; overflow: hidden auto; overscroll-behavior: contain; touch-action: pan-y; }
  .menu { min-width: 224px; padding: 6px; border-radius: 12px; font-size: 13px; }
  .row { display: flex; align-items: center; gap: 6px; width: 100%; min-height: 28px; padding: 0 8px 0 6px; border-radius: 7px; color: var(--ink); text-align: start; }
  .row:focus-visible, .segments button:focus-visible { outline-offset: -2px; }
  .mark { display: grid; place-items: center; flex: none; width: 16px; color: var(--teal); }
  .dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
  .name { flex: 1; min-width: 0; }
  .row kbd { margin-inline-start: 16px; }
  .segments { display: grid; grid-template-columns: 1fr 1fr; gap: 2px; margin: 6px 4px 4px; padding: 2px; border: 1px solid var(--line); border-radius: 8px; }
  .segments button { min-width: 0; min-height: 24px; padding: 0 8px; border-radius: 6px; font-size: 12px; }
  .segments button[aria-pressed='false'] { color: var(--muted); }
  .rule { height: 1px; margin: 6px 4px; background: var(--line); }
  .heading { padding: 2px 8px 4px; color: var(--faint); font-size: 11px; }
  /* The note wraps to the menu instead of widening it. */
  .menu p { width: 0; min-width: calc(100% - 16px); margin: 6px 8px 4px; color: var(--faint); font-size: 11px; }
</style>
