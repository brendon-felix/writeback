<script lang="ts">
  import { clampEditorWidth, defaultEditorWidth, dragEditorWidth, editorEdges, minimumEditorWidth } from './editor-width';
  import type { EditorEdge } from './editor-width';
  let { width = $bindable(), available, frame, oncommit }: {
    width: number; available: number; frame: HTMLDivElement; oncommit: () => void;
  } = $props();
  let drag = $state<{ pointer: number; x: number; start: number; original: number; side: EditorEdge }>();
  let near = $state<EditorEdge>();
  let edges = $state<{ left: number; right: number }>();
  const guideGap = 9;
  // The heading disclosure occupies the 22px before the first text column.
  const foldGuideGap = 34;

  function measureEdges() {
    const content = frame.querySelector<HTMLElement>('.cm-content');
    if (!content) return;
    const bounds = frame.getBoundingClientRect();
    const column = content.getBoundingClientRect();
    const padding = getComputedStyle(content);
    // Keep the entire left grip outside the disclosure lane and line-number gutter.
    const textStart = column.left + parseFloat(padding.paddingLeft);
    const gutter = frame.querySelector('.cm-gutters');
    const leftGuide = Math.min(textStart - foldGuideGap, (gutter?.getBoundingClientRect().left ?? Infinity) - guideGap - 2);
    edges = {
      left: Math.max(9, leftGuide - bounds.left),
      right: Math.min(bounds.width - 9, column.right - bounds.left - parseFloat(padding.paddingRight) + guideGap),
    };
  }

  $effect(() => {
    // Padding can change without a resize of the content's border box.
    void width;
    void available;
    measureEdges();
  });

  $effect(() => {
    const content = frame.querySelector('.cm-content');
    const observer = new ResizeObserver(measureEdges);
    observer.observe(frame);
    if (content) observer.observe(content);
    return () => observer.disconnect();
  });
  const minimum = $derived(Math.min(minimumEditorWidth, available));
  const actual = $derived(clampEditorWidth(width, available));
  const hint = 'Drag to resize. Double-click or press Enter to reset.';

  function trackHover(event: PointerEvent) {
    if (drag || event.pointerType === 'touch') return;
    const bounds = frame.getBoundingClientRect();
    if (event.target instanceof Element && event.target.closest('.wb-list-fold, .cm-foldPlaceholder, .cm-gutters')) {
      near = undefined;
      return;
    }
    if (event.clientY < bounds.top || event.clientY > bounds.bottom || event.clientX < bounds.left || event.clientX > bounds.right) {
      near = undefined;
      return;
    }
    const x = event.clientX - bounds.left;
    near = edges && Math.abs(x - edges.left) <= 16 ? 'left'
      : edges && Math.abs(x - edges.right) <= 16 ? 'right' : undefined;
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
  <div class="editor-width-guide" class:left={edge === 'left'} class:visible={!!(near || drag)} style:left={edges ? `${edges[edge]}px` : undefined} aria-hidden="true"></div>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex (keyboard-adjustable separator) -->
  <div class="editor-width-grip" class:left={edge === 'left'} class:near={!drag && near === edge} class:dragging={drag?.side === edge}
    style:left={edges ? `${edges[edge]}px` : undefined}
    role="separator" tabindex="0" aria-orientation="vertical" aria-label={`Editor width, ${edge} edge`} aria-controls="note-editor"
    aria-valuemin={minimum} aria-valuemax={available} aria-valuenow={actual} aria-valuetext={`${actual} pixels`}
    aria-describedby="editor-width-hint" title={hint}
    onpointerdown={(event) => startDrag(event, edge)} onpointermove={moveDrag} onpointerup={finishDrag} onpointercancel={finishDrag}
    onlostpointercapture={finishDrag} ondblclick={reset} onkeydown={(event) => keyResize(event, edge)}>
    <span aria-hidden="true"></span>
  </div>
{/each}
<span class="sr-only" id="editor-width-hint">Use the arrow keys to resize. Press Enter to reset.</span>
