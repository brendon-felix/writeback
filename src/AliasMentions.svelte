<script lang="ts">
  import { onMount } from 'svelte';
  import { X } from 'lucide-svelte';
  import type { AliasMention, AliasMentions } from './native';
  import { dismissBackdrop } from './dismiss-backdrop';

  let { title, load, open, link, dismiss }: {
    title: string;
    load: () => Promise<AliasMentions>;
    open: (hit: AliasMention) => void;
    link: (hit: AliasMention) => Promise<boolean>;
    dismiss: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let result = $state<AliasMentions>();
  let problem = $state('');
  let pending = $state(false);
  let ordinal = 0;
  async function refresh() {
    const request = ++ordinal;
    pending = true;
    problem = '';
    try {
      const found = await load();
      if (request === ordinal) result = found;
    } catch (reason) {
      if (request === ordinal) problem = String(reason);
    } finally {
      if (request === ordinal) pending = false;
    }
  }
  onMount(() => {
    dialog.showModal();
    void refresh();
    return () => { ordinal++; };
  });
  async function linkHit(hit: AliasMention) {
    pending = true;
    try {
      if (!await link(hit)) problem = 'This note changed after the search. Refresh before linking.';
    } finally { pending = false; }
  }
</script>

<dialog class="picker legible alias-mentions" aria-label="Unlinked alias mentions" bind:this={dialog} use:dismissBackdrop={dismiss}
  oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <header><h2>Unlinked alias mentions</h2><button class="icon-button" aria-label="Close alias mentions" onclick={dismiss}><X size={15} /></button></header>
  <p>Mentions of aliases for <strong>{title}</strong></p>
  {#if problem}<p role="alert">{problem}</p>{/if}
  {#if pending}<p role="status">Checking notes…</p>
  {:else if result && !result.hits.length}<p role="status">No unlinked alias mentions found.</p>{/if}
  <div class="mention-list" aria-label="Alias mention results">
    {#each result?.hits ?? [] as hit (`${hit.id}:${hit.line}:${hit.column}`)}
      <div class="mention-row">
        <button class="mention-open" aria-label={`Open ${hit.title}, line ${hit.line}`} onclick={() => open(hit)} disabled={pending}>
          <strong>{hit.title} · {hit.line}</strong><span>{hit.snippet}</span>
        </button>
        <button class="settings-reset" onclick={() => linkHit(hit)} disabled={pending}>Link</button>
      </div>
    {/each}
  </div>
  {#if result?.truncated}<p>Showing a limited set of matching lines.</p>{/if}
  <footer><button class="settings-reset" onclick={refresh} disabled={pending}>Refresh</button></footer>
</dialog>

<style>
  header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 8px 12px; }
  footer { justify-content: end; }
  h2 { font-size: 15px; margin: 0; }
  p { margin: 4px 12px; font-size: 12px; color: var(--muted); }
  .mention-list { max-height: 53vh; overflow: auto; }
  .mention-row { display: flex; align-items: center; gap: 8px; padding: 5px 12px; border-bottom: 1px solid var(--line); }
  .mention-open { display: grid; text-align: left; gap: 3px; flex: 1; min-width: 0; padding: 4px; }
  .mention-open span { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
</style>
