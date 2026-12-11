<script lang="ts">
  import { clampEditorWidth, defaultEditorWidth, dragEditorWidth, editorEdges, minimumEditorWidth } from './editor-width';
  import type { EditorEdge } from './editor-width';
  let { width = $bindable(), available, frame, oncommit }: {
    width: number; available: number; frame: HTMLDivElement; oncommit: () => void;
  } = $props();
  let drag = $state<{ pointer: number; x: number; start: number; original: number; side: EditorEdge }>();
  let near = $state<EditorEdge>();
  const minimum = $derived(Math.min(minimumEditorWidth, available));
  const actual = $derived(clampEditorWidth(width, available));
  const hint = 'Drag to resize. Double-click or press Enter to reset.';

  function trackHover(event: PointerEvent) {
    if (drag || event.pointerType === 'touch') return;
    const bounds = frame.getBoundingClientRect();
    if (event.clientY < bounds.top || event.clientY > bounds.bottom || event.clientX < bounds.left || event.clientX > bounds.right) {
      near = undefined;
      return;
    }
    const x = event.clientX - (bounds.left + bounds.width / 2);
    // Match the divider inset at full width so the grip stays clear of the scrollbar.
    const edge = Math.min(width / 2, bounds.width / 2 - 14);
    near = Math.abs(Math.abs(x) - edge) <= 23 ? (x < 0 ? 'left' : 'right') : undefined;
  }

  $effect(() => {
    const target = frame;
    const leave = () => { near = undefined; };
    target.addEventListener('pointermove', trackHover);
    target.addEventListener('pointerleave', leave);
    return () => {
      target.removeEventListener('pointermove', trackHover);
      target.removeEventListener('pointerleave', leave);
    };
  });

  function startDrag(event: PointerEvent, side: EditorEdge) {
    if (event.button !== 0 || !event.isPrimary || drag) return;
    event.preventDefault();
    if (event.currentTarget instanceof HTMLElement) event.currentTarget.setPointerCapture(event.pointerId);
    drag = { pointer: event.pointerId, x: event.clientX, start: actual, original: width, side };
  }

  function moveDrag(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const next = dragEditorWidth(drag.start, event.clientX - drag.x, available, drag.side);
    // Don't discard a wider preference merely because a smaller window clipped it.
    if (next !== drag.start || width !== drag.original) width = next === drag.start ? drag.original : next;
  }

  function finishDrag(event: PointerEvent) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const { original } = drag;
    drag = undefined;
    if (event.type === 'pointercancel') width = original;
    else if (event.type === 'pointerup') trackHover(event);
    if (event.type !== 'pointercancel' && width !== original) oncommit();
  }

  function reset() {
    width = defaultEditorWidth;
    near = undefined;
    oncommit();
  }

  function keyResize(event: KeyboardEvent, side: EditorEdge) {
    const step = event.shiftKey ? 64 : 24;
    switch (event.key) {
      case 'Enter': event.preventDefault(); reset(); return;
      case 'ArrowLeft': case 'ArrowRight': {
        const outward = event.key === (side === 'left' ? 'ArrowLeft' : 'ArrowRight');
        const next = clampEditorWidth(actual + (outward ? step : -step), available);
        if (next !== actual) width = next;
        break;
      }
      case 'Home': width = minimum; break;
      case 'End': width = available; break;
      default: return;
    }
    event.preventDefault();
    oncommit();
  }
</script>

{#each editorEdges as edge (edge)}
  <div class="editor-width-guide" class:left={edge === 'left'} class:visible={!!(near || drag)} aria-hidden="true"></div>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex (keyboard-adjustable separator) -->
  <div class="editor-width-grip" class:left={edge === 'left'} class:near={!drag && near === edge} class:dragging={drag?.side === edge}
    role="separator" tabindex="0" aria-orientation="vertical" aria-label={`Editor width, ${edge} edge`} aria-controls="note-editor"
    aria-valuemin={minimum} aria-valuemax={available} aria-valuenow={actual} aria-valuetext={`${actual} pixels`}
    aria-describedby="editor-width-hint" title={hint}
    onpointerdown={(event) => startDrag(event, edge)} onpointermove={moveDrag} onpointerup={finishDrag} onpointercancel={finishDrag}
    onlostpointercapture={finishDrag} ondblclick={reset} onkeydown={(event) => keyResize(event, edge)}>
    <span aria-hidden="true"></span>
  </div>
{/each}
<span class="sr-only" id="editor-width-hint">Use the arrow keys to resize. Press Enter to reset.</span>
