<script lang="ts">
  import { ArrowLeft, ArrowRight } from 'lucide-svelte';

  let { canBack, canForward, onBack, onForward }: {
    canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void;
  } = $props();
</script>

<div class="history-pill glass" role="group" aria-label="Note history">
  <button type="button" aria-label="Back" title="Back" disabled={!canBack} onclick={onBack}><ArrowLeft size={15} aria-hidden="true" /></button>
  <button type="button" aria-label="Forward" title="Forward" disabled={!canForward} onclick={onForward}><ArrowRight size={15} aria-hidden="true" /></button>
</div>

<style>
  /* Subthread's Back/Done pill, with Writeback's cross-platform glass surface. */
  .history-pill { display: flex; flex: none; align-items: center; gap: 4px; padding: 3px; border-width: 1px; border-radius: 20px; }
  button { display: grid; flex: none; place-items: center; width: 32px; height: 32px; border-radius: 50%; }
  button:enabled:hover { background: var(--teal-wash); }
  button:enabled:active { background: color-mix(in srgb, var(--teal-wash) 50%, transparent); }
  button:focus-visible { outline-offset: -2px; }
</style>
