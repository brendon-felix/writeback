<script lang="ts">
  import { onMount } from 'svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { Copy, Minus, Square, X } from 'lucide-svelte';

  const window = getCurrentWindow();
  let max = $state(false);
  const sync = () => { void window.isMaximized().then(value => { max = value; }).catch(() => {}); };
  onMount(() => {
    sync();
    const unsubscribe = window.onResized(sync);
    return () => { void unsubscribe.then(unlisten => unlisten()).catch(() => {}); };
  });
</script>

<div class="caption-controls">
  <button aria-label="Minimize" onclick={() => window.minimize().catch(() => {})}><Minus size={12} /></button>
  <button aria-label={max ? 'Restore' : 'Maximize'} onclick={() => window.toggleMaximize().catch(() => {})}>
    {#if max}<Copy size={11} />{:else}<Square size={10} />{/if}
  </button>
  <button class="caption-close" aria-label="Close" onclick={() => window.close().catch(() => {})}><X size={13} /></button>
</div>
