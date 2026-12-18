<script lang="ts">
  import { ArrowLeft, ArrowRight } from 'lucide-svelte';

  let { canBack, canForward, onBack, onForward }: {
    canBack: boolean; canForward: boolean; onBack: () => void; onForward: () => void;
  } = $props();
</script>

<div class="history-pill" role="group" aria-label="View history">
  <button type="button" aria-label="Back" title="Back" disabled={!canBack} onclick={onBack}><ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" /></button>
  <button type="button" aria-label="Forward" title="Forward" disabled={!canForward} onclick={onForward}><ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" /></button>
</div>

<style>
  /* Subthread's Tauri thread header: App.svelte .pill, styles.css .glass,
     and GlassButton.svelte .gb. */
  .history-pill {
    --history-fill: rgb(34 33 37 / .5);
    --history-solid: #1e1d21;
    --history-hover: #302c3099;
    --history-press: #88abac24;
    isolation: isolate;
    display: flex; flex: none; align-items: center; gap: 2px; padding: 2px;
    border: .5px solid rgb(255 255 255 / .14); border-radius: 999px;
    background: var(--history-solid); color: #dedcda;
    box-shadow: 0 8px 24px rgb(0 0 0 / .22), 0 1px 2px rgb(0 0 0 / .16);
  }
  @supports (backdrop-filter: blur(20px)) or (-webkit-backdrop-filter: blur(20px)) {
    .history-pill {
      background: var(--history-fill);
      -webkit-backdrop-filter: blur(20px) saturate(160%);
      backdrop-filter: blur(20px) saturate(160%);
    }
  }
  :global(:where(.windows)) .history-pill { background: rgb(30 29 33 / .96); -webkit-backdrop-filter: none; backdrop-filter: none; }
  @media (prefers-reduced-transparency: reduce) {
    .history-pill { background: var(--history-solid); -webkit-backdrop-filter: none; backdrop-filter: none; }
  }
  button { display: grid; flex: none; place-items: center; width: 30px; height: 30px; border-radius: 50%; transition: background .12s, transform .08s; }
  button:enabled:hover { background: var(--history-hover); }
  button:enabled:active { background: var(--history-press); transform: scale(.94); }
  button:disabled { opacity: .35; }
  button:focus-visible { outline: 2px solid #88abac; outline-offset: 1px; }
  :global(.mac) .history-pill {
    --history-hover: var(--mac-control-hover);
    --history-press: var(--mac-control-pressed);
    height: var(--mac-toolbar-control);
    padding: 2px;
    gap: 1px;
    border: 1px solid var(--mac-chrome-line);
    border-radius: 9px;
    background: var(--mac-control-fill);
    color: var(--muted);
    box-shadow: none;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
  :global(.mac) button { border-radius: 6px; }
  :global(.mac) button:focus-visible { outline-color: var(--ring); }
  @media (prefers-reduced-motion: reduce) {
    button { transition: none; }
    button:enabled:active { transform: none; }
  }
</style>
