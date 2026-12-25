<script lang="ts">
  import { dismissBackdrop } from './dismiss-backdrop';
  import { onMount, tick } from 'svelte';
  import { BookOpen, Braces, File, FileArchive, FileAudio, FileCode, FileImage, FileSpreadsheet, FileTerminal, FileText, FileVideo, Folder, FolderOpen, Search, X } from 'lucide-svelte';
  import { desktop } from './native';
  import { fileKind, filterEntries, splitPath, type FileChoice } from './file-picker';
  import type { FolderEntry, Note } from './native';

  let { relativeTo, onClose, onOpen }: { relativeTo: string | null; onClose(): void; onOpen(note: Note): void } = $props();
  const icons = { folder: Folder, markdown: BookOpen, text: FileText, data: Braces, table: FileSpreadsheet, shell: FileTerminal, code: FileCode, image: FileImage, audio: FileAudio, video: FileVideo, archive: FileArchive, other: File };
  const windows = /Win/.test(navigator.platform);
  const limit = 500;
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let query = $state('');
  let base = $state('');
  let listing = $state.raw<{ folder: string; entries: FolderEntry[] }>();
  let selected = $state(0);
  let busy = $state(false);
  let error = $state('');
  let serial = 0;
  let requested: string | undefined;
  let pending: Promise<void> = Promise.resolve();

  const path = $derived(splitPath(query, windows));
  const loading = $derived(listing?.folder !== path.folder);
  const results = $derived(loading ? [] : filterEntries(listing!.entries, path.filter));

  async function load(folder: string) {
    const request = ++serial;
    requested = folder;
    try {
      const found = await desktop.listFolder(folder, relativeTo);
      if (request !== serial) return;
      base = found.base;
      listing = { folder, entries: found.entries };
    } catch (e) {
      if (request !== serial) return;
      listing = { folder, entries: [] };
      error = String(e);
    }
  }

  function update() {
    selected = 0;
    if (path.folder === requested) {
      if (listing?.entries.length) error = '';
      return;
    }
    error = '';
    pending = load(path.folder);
  }

  async function show(text: string) {
    query = text;
    update();
    await tick();
    input.focus();
    input.setSelectionRange(text.length, text.length);
    input.scrollLeft = input.scrollWidth;
  }

  const typed = (item: FileChoice) => path.folder + item.name + (item.folder ? '/' : '');

  async function choose(item: FileChoice) {
    if (busy) return;
    if (item.folder) { await show(typed(item)); return; }
    busy = true;
    error = '';
    try { onOpen(await desktop.openFile(typed(item), relativeTo)); }
    catch (e) { error = String(e); }
    finally { busy = false; }
  }

  async function browse() {
    if (busy) return;
    busy = true;
    error = '';
    try {
      const note = await desktop.browseFile(relativeTo);
      if (note) onOpen(note);
    } catch (e) { error = String(e); }
    finally { busy = false; }
  }

  async function key(event: KeyboardEvent) {
    if (event.isComposing || busy) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const count = Math.min(results.length, limit);
      if (!count) return;
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      dialog.querySelector(`#file-choice-${selected}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
      // A finished path keeps Tab for moving to the buttons.
      if (event.key === 'Tab' && !loading && (!results[selected] || typed(results[selected]) === query)) return;
      event.preventDefault();
      const text = query;
      // A pasted path may be submitted before its folder has been read.
      await pending;
      const item = results[selected];
      if (query !== text || !item) return;
      if (event.key === 'Tab') await show(typed(item));
      else await choose(item);
    }
  }

  onMount(() => {
    dialog.showModal();
    input.focus();
    update();
    return () => { serial++; };
  });
</script>

<dialog class="picker file-picker legible" aria-label="Open File" bind:this={dialog} use:dismissBackdrop={() => { if (!busy) onClose(); }} oncancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
  <div class="picker-input"><Search size={18} /><input bind:this={input} bind:value={query} role="combobox" aria-expanded="true" aria-controls="file-choices" aria-activedescendant={results.length ? `file-choice-${selected}` : undefined} aria-label="File path" placeholder={base ? `Path in ${base}` : 'File path'} autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" oninput={update} onkeydown={key} /><button class="icon-button" aria-label="Close Open File" disabled={busy} onclick={onClose}><X size={16} /></button></div>
  <div class="picker-items" id="file-choices" role="listbox" aria-label="Files and folders" aria-busy={loading}>
    {#each results.slice(0, limit) as item, i (item.name)}
      {@const Icon = icons[fileKind(item)]}
      <button id={`file-choice-${i}`} role="option" aria-selected={i === selected} tabindex="-1" class:current={i === selected} class:unsupported={!item.supported} disabled={busy} title={item.supported ? typed(item) : `${typed(item)} (file type not supported)`} onclick={() => choose(item)}><Icon size={15} /><span>{#if item.matches.size}{#each item.name.split('') as character, at}{#if item.matches.has(at)}<b>{character}</b>{:else}{character}{/if}{/each}{:else}{item.name}{/if}</span></button>
    {:else}
      {#if !loading && !error}<p>{path.filter ? 'No matches in this folder.' : 'This folder is empty.'}</p>{/if}
    {/each}
    {#if results.length > limit}<p>{results.length - limit} more. Keep typing to narrow the list.</p>{/if}
  </div>
  {#if error}<p class="file-error" role="alert">{error}</p>{/if}
  <div class="file-picker-actions">
    <button disabled={busy} onclick={browse}><FolderOpen size={15} /> Browse…</button>
    <span>Tab completes · Enter opens</span>
  </div>
</dialog>
