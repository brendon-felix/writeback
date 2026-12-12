<script lang="ts">
  import { ArrowLeft, ArrowRight } from 'lucide-svelte';

  let { canBack, canForward, onBack, onForward }: {
    canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void;
  } = $props();
</script>

<div class="history-pill" role="group" aria-label="Note history">
  <button type="button" aria-label="Back" title="Back" disabled={!canBack} onclick={onBack}><ArrowLeft size={15} aria-hidden="true" /></button>
  <button type="button" aria-label="Forward" title="Forward" disabled={!canForward} onclick={onForward}><ArrowRight size={15} aria-hidden="true" /></button>
</div>

<style>
  /* Subthread's back_pill: 32px buttons, gap_1, the Liquid Overlay fill, and shadow_lg. */
  .history-pill {
    --history-fill: #2b282b;
    --history-hover: #dedcda12;
    display: flex; flex: none; align-items: center; gap: 4px; padding: 3px;
    border: 1px solid #ffffff26; border-radius: 20px;
    background: var(--history-fill); color: #dedcda;
    box-shadow: 0 10px 15px -3px rgb(0 0 0 / .1), 0 4px 6px -4px rgb(0 0 0 / .1);
  }
  @media (prefers-color-scheme: light) {
    .history-pill { --history-fill: #fffefa; --history-hover: #2e282a0f; color: #2e282a; }
  }
  @supports (backdrop-filter: blur(8px)) or (-webkit-backdrop-filter: blur(8px)) {
    .history-pill {
      background: color-mix(in srgb, var(--history-fill) 55%, transparent);
      -webkit-backdrop-filter: blur(8px);
      backdrop-filter: blur(8px);
    }
  }
  :global(.windows) .history-pill { background: var(--history-fill); -webkit-backdrop-filter: none; backdrop-filter: none; }
  @media (prefers-reduced-transparency: reduce) {
    .history-pill { background: var(--history-fill); -webkit-backdrop-filter: none; backdrop-filter: none; }
  }
  button { display: grid; flex: none; place-items: center; width: 32px; height: 32px; border-radius: 50%; }
  button:enabled:hover { background: var(--history-hover); }
  button:enabled:active { background: color-mix(in srgb, var(--history-hover) 50%, transparent); }
  button:focus-visible { outline-offset: -2px; }
</style>
