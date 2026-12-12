<script lang="ts">
  import { dismissBackdrop } from './dismiss-backdrop';
  import { onMount, tick } from 'svelte';
  import { FileText, Search, X } from 'lucide-svelte';
  import { desktop } from './native';
  import type { NoteHit, NoteSearchResults } from './native';

  let { initial, drafts, choose, dismiss }: {
    initial: string; drafts: () => Record<string, string>; choose: (hit: NoteHit, event: MouseEvent | KeyboardEvent) => void; dismiss: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let query = $state('');
  let hits = $state<NoteHit[]>([]);
  let truncated = $state(false);
  let active = $state(0);
  let busy = $state(false);
  let error = $state('');
  let request = 0;
  let timer: ReturnType<typeof setTimeout>;
  let inFlight: Promise<NoteSearchResults> | undefined;

  function queue() {
    clearTimeout(timer);
    const stamp = ++request;
    const term = query.trim();
    hits = [];
    active = 0;
    error = '';
    truncated = false;
    busy = !!term;
    if (!term) return;
    timer = setTimeout(async () => {
      if (inFlight) await inFlight.catch(() => {});
      if (stamp !== request) return;
      const pending = desktop.search(term, drafts());
      inFlight = pending;
      try {
        const result = await pending;
        if (stamp !== request) return;
        hits = result.hits;
        truncated = result.truncated;
      } catch (reason) {
        if (stamp === request) error = String(reason);
      } finally {
        if (inFlight === pending) inFlight = undefined;
        if (stamp === request) busy = false;
      }
    }, 140);
  }

  function keys(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!hits.length) return;
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      dialog.querySelector(`#note-hit-${active}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && hits[active]) {
      event.preventDefault();
      choose(hits[active], event);
    }
  }

  onMount(() => {
    query = initial;
    dialog.showModal();
    void tick().then(() => {
      if (!input.isConnected || !dialog.open) return;
      input.focus();
      // A chosen tag is the filter, not text to replace on the next keypress.
      if (/^tag:#\S+$/i.test(initial)) input.setSelectionRange(query.length, query.length);
      else input.select();
    });
    queue();
    return () => { request++; clearTimeout(timer); };
  });
</script>

<dialog class="picker note-search legible" bind:this={dialog} use:dismissBackdrop={dismiss} aria-label="Search all notes"
  oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <div class="picker-input"><Search size={18} />
    <input bind:this={input} value={query} oninput={(event) => { query = event.currentTarget.value; queue(); }} onkeydown={keys}
      aria-label="Search all notes" role="combobox" aria-autocomplete="list" aria-controls="note-search-hits"
      aria-expanded={hits.length > 0} aria-activedescendant={hits.length ? `note-hit-${active}` : undefined}
      placeholder="Search all notes…" maxlength="240" />
    <button class="icon-button" aria-label="Close search" onclick={dismiss}><X size={15} /></button>
  </div>
  <div id="note-search-hits" class="note-search-hits" role="listbox" aria-label="Search results" aria-busy={busy}>
    {#each hits as hit, index (`${hit.id}:${hit.line}:${!!hit.snippet}`)}
      <button id={`note-hit-${index}`} role="option" tabindex="-1" aria-selected={index === active}
        onclick={(event) => choose(hit, event)}>
        <FileText size={15} />
        <span><strong>{hit.title}</strong>{#if hit.snippet}<small>{hit.snippet}</small>{/if}</span>
        <samp>{hit.snippet ? `Ln ${hit.line}` : hit.group}</samp>
      </button>
    {/each}
  </div>
  <p class="note-search-status" role="status">{#if error}{error}{:else if busy}Searching…{:else if !query.trim()}Search workspace notes and opened files. Use tag:#name to find notes by tag.{:else if !hits.length}No matches.{:else if truncated}Showing {hits.length} matches. Refine your search for more specific results.{:else}{hits.length} {hits.length === 1 ? 'match' : 'matches'}{/if}</p>
</dialog>
