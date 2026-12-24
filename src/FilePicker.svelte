<script lang="ts">
  import { dismissBackdrop } from './dismiss-backdrop';
  import { onMount } from 'svelte';
  import { FileText, FolderOpen, Search, X } from 'lucide-svelte';
  import { desktop } from './native';
  import type { FileMatch, Note } from './native';

  let { relativeTo, onClose, onOpen }: { relativeTo: string | null; onClose(): void; onOpen(note: Note): void } = $props();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let query = $state('');
  let results = $state<FileMatch[]>([]);
  let selected = $state(0);
  let loading = $state(true);
  let busy = $state(false);
  let error = $state('');
  let serial = 0;
  let timer: ReturnType<typeof setTimeout>;

  function search() {
    const request = ++serial;
    clearTimeout(timer);
    results = [];
    selected = 0;
    loading = true;
    error = '';
    timer = setTimeout(async () => {
      try {
        const matches = await desktop.findFiles(query.trim(), relativeTo);
        if (request === serial) results = matches;
      } catch (e) { if (request === serial) error = String(e); }
      finally { if (request === serial) loading = false; }
    }, 120);
  }

  async function open(path: string) {
    if (!path || busy) return;
    busy = true;
    error = '';
    try { onOpen(await desktop.openFile(path, relativeTo)); }
    catch (e) { error = String(e); }
    finally { busy = false; }
  }

  async function browse(folder: boolean) {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const note = await desktop.browseFile(folder, relativeTo);
      if (note) onOpen(note);
      else if (folder) { search(); input.focus(); }
    } catch (e) { error = String(e); }
    finally { busy = false; }
  }

  function key(event: KeyboardEvent) {
    if (event.isComposing || busy) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      selected = Math.max(0, Math.min(results.length - 1, selected + (event.key === 'ArrowDown' ? 1 : -1)));
      dialog.querySelector(`#file-choice-${selected}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const path = query.trim();
      void open(event.shiftKey ? path : results[selected]?.path ?? path);
    }
  }

  onMount(() => {
    dialog.showModal();
    input.focus();
    search();
    return () => { serial++; clearTimeout(timer); };
  });
</script>

<dialog class="picker file-picker legible" aria-label="Open File" bind:this={dialog} use:dismissBackdrop={() => { if (!busy) onClose(); }} oncancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
  <div class="picker-input"><Search size={18} /><input bind:this={input} bind:value={query} aria-label="Find a file or enter a path" placeholder="Find a file or enter a path…" oninput={search} onkeydown={key} /><button class="icon-button" aria-label="Close Open File" disabled={busy} onclick={onClose}><X size={16} /></button></div>
  <div class="picker-items" aria-busy={loading}>
    {#each results as result, i (result.path)}
      <button id={`file-choice-${i}`} class:current={i === selected} disabled={busy} title={result.path} onclick={() => open(result.path)}><FileText size={15} /><span>{result.label}</span></button>
    {:else}
      <p>{loading ? 'Finding files…' : query ? 'No matches. Press Enter to open the typed path.' : 'No supported text or source files in this search folder.'}</p>
    {/each}
  </div>
  {#if error}<p class="file-error" role="alert">{error}</p>{/if}
  <div class="file-picker-actions">
    <button disabled={busy} onclick={() => browse(false)}><FolderOpen size={15} /> Browse…</button>
    <button disabled={busy} onclick={() => browse(true)}>Choose Search Folder…</button>
    {#if query.trim()}<span>Shift+Enter opens the typed path</span>{/if}
  </div>
</dialog>
