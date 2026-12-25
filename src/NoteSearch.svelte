<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { ArrowDownUp, CaseSensitive, FileText, LayoutGrid, List, ListFilter, Search, X } from 'lucide-svelte';
  import { desktop } from './native';
  import type { NoteHit, NoteQueryResults, NoteSummary, SearchHighlight } from './native';
  import type { GallerySize } from './gallery-size';
  import { searchPatterns } from './search-highlight';
  import { searchFilters, searchSortGroups, searchSortLabel, type SearchSort } from './search-options';
  import SearchText from './SearchText.svelte';
  import VaultGallery from './VaultGallery.svelte';

  let { initial, initialScroll = 0, notes, drafts, layout, sort, matchCase, onOptions, onQuery, showMenu, choose, dismiss, onMenu, cardSize, readPreview, readImage, readAttachment, busy: opening }: {
    initial: string;
    initialScroll?: number;
    notes: NoteSummary[];
    drafts: () => Record<string, string>;
    layout: 'list' | 'gallery';
    sort: SearchSort;
    matchCase: boolean;
    onOptions: (options: { layout?: 'list' | 'gallery'; sort?: SearchSort; matchCase?: boolean }) => void;
    showMenu: (event: MouseEvent, items: ({ label: string; checked?: boolean; run: () => void } | null)[]) => void;
    onQuery: (query: string) => void;
    choose: (hit: NoteHit, event: MouseEvent | KeyboardEvent) => void;
    dismiss: () => void;
    onMenu: (event: MouseEvent | KeyboardEvent, id: string) => void;
    cardSize: GallerySize;
    readPreview: (id: string) => Promise<string>;
    readImage: (id: string, path: string, wiki: boolean) => Promise<ArrayBuffer>;
    readAttachment: (path: string) => Promise<ArrayBuffer>;
    busy: boolean;
  } = $props();
  let input: HTMLInputElement;
  let frame: HTMLDivElement;
  let query = $state(untrack(() => initial));
  let hits = $state.raw<NoteHit[]>([]);
  let shownQuery = '';
  let highlights = $state.raw<SearchHighlight[]>([]);
  let truncated = $state(false);
  let active = $state(0);
  let busy = $state(false);
  let error = $state('');
  let restoreScroll: number | undefined = untrack(() => initialScroll) || undefined;
  let request = 0;
  let timer: ReturnType<typeof setTimeout>;
  let inFlight: Promise<NoteQueryResults> | undefined;

  const patterns = $derived(searchPatterns(highlights));
  const hitsByNote = $derived.by(() => {
    const groups = new Map<string, NoteHit[]>();
    for (const hit of hits) groups.set(hit.id, [...groups.get(hit.id) ?? [], hit]);
    return groups;
  });
  const folder = $derived.by(() => {
    const summaries = new Map(notes.map(note => [note.id, note]));
    return { path: '', folders: [], notes: [...hitsByNote].map(([id, [hit]]): NoteSummary =>
      summaries.get(id) ?? { id, title: hit.title, group: hit.group, modifiedMs: 0 }) };
  });

  export function focus(select = true) {
    input.focus({ preventScroll: true });
    // A chosen tag is the filter, not text to replace on the next keypress.
    if (!select || /^tag:#\S+$/i.test(query)) input.setSelectionRange(query.length, query.length);
    else input.select();
  }
  export function setQuery(value: string) {
    if (value !== query) edit(value);
    void tick().then(() => { if (input?.isConnected) focus(); });
  }
  export function scroll() { return restoreScroll ?? frame.scrollTop; }

  function edit(value: string) {
    query = value;
    restoreScroll = undefined;
    onQuery(value);
    queue();
  }

  const separated = <T,>(groups: readonly (readonly T[])[]) => groups.flatMap((group, i) => i ? [null, ...group] : [...group]);
  function sortMenu(event: MouseEvent) {
    showMenu(event, separated(searchSortGroups).map(item => item && { label: item.label, checked: item.order === sort, run: () => onOptions({ sort: item.order }) }));
  }
  function filterMenu(event: MouseEvent) {
    const at = input.selectionStart ?? query.length;
    showMenu(event, separated(searchFilters).map(item => item && { label: item.label, run: () => {
      const before = query.slice(0, at), after = query.slice(at);
      const lead = before + (before && !/[\s(-]$/.test(before) ? ' ' : '');
      edit(lead + item.insert + (after && !/^[\s)]/.test(after) ? ' ' : '') + after);
      const caret = lead.length + (item.caret ?? item.insert.length);
      // The menu returns focus to its button first.
      setTimeout(() => { if (input?.isConnected) { input.focus(); input.setSelectionRange(caret, caret); } });
    } }));
  }

  function queue(delay = 140) {
    clearTimeout(timer);
    const stamp = ++request;
    const term = query.trim();
    const key = JSON.stringify([term, matchCase, sort]);
    error = '';
    busy = !!term;
    if (!term) {
      hits = [];
      shownQuery = '';
      truncated = false;
      active = 0;
      return;
    }
    timer = setTimeout(async () => {
      if (inFlight) await inFlight.catch(() => {});
      if (stamp !== request) return;
      const pending = desktop.query(term, drafts(), matchCase, sort);
      inFlight = pending;
      try {
        const result = await pending;
        if (stamp !== request) return;
        const changed = key !== shownQuery;
        // Keep the old results and their highlights until the new ones arrive.
        hits = result.hits;
        truncated = result.truncated;
        highlights = result.highlights;
        shownQuery = key;
        active = changed ? 0 : Math.min(active, Math.max(0, hits.length - 1));
        await tick();
        if (stamp !== request) return;
        if (restoreScroll !== undefined) restore();
        else if (changed) frame.scrollTop = 0;
      } catch (reason) {
        if (stamp !== request) return;
        hits = [];
        truncated = false;
        shownQuery = '';
        highlights = [];
        error = String(reason);
      } finally {
        if (inFlight === pending) inFlight = undefined;
        if (stamp === request) busy = false;
      }
    }, delay);
  }

  // Gallery cards gain height as they are measured and previews load.
  function restore(attempts = 30) {
    if (restoreScroll === undefined || !frame?.isConnected) return;
    frame.scrollTop = restoreScroll;
    if (Math.abs(frame.scrollTop - restoreScroll) < 2 || !attempts) restoreScroll = undefined;
    else requestAnimationFrame(() => restore(attempts - 1));
  }

  function keys(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (!hits.length || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (layout === 'gallery') {
        if (event.key === 'ArrowUp') return;
        event.preventDefault();
        frame.querySelector<HTMLElement>('[data-gallery-note]')?.focus();
        return;
      }
      event.preventDefault();
      active = (active + (event.key === 'ArrowDown' ? 1 : -1) + hits.length) % hits.length;
      frame.querySelector(`#note-hit-${active}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && !busy) {
      const hit = hits[layout === 'list' ? active : 0];
      if (!hit) return;
      event.preventDefault();
      choose(hit, event);
    }
  }

  function escape(event: KeyboardEvent) {
    if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    dismiss();
  }

  function chooseLayout(next: 'list' | 'gallery') {
    if (next === layout) return;
    active = 0;
    restoreScroll = undefined;
    frame.scrollTop = 0;
    onOptions({ layout: next });
  }

  let first = true;
  $effect(() => {
    // Saves, file changes and refreshes replace the catalog.
    void [notes, sort, matchCase];
    untrack(() => { queue(first ? 0 : 60); first = false; });
  });
  onMount(() => () => { request++; clearTimeout(timer); });
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Escape returns to the previous view) -->
<section class="note-search" aria-label="Search all notes" onkeydown={escape}>
  <header>
    <div class="search-tools">
      <div class="search-field">
        <Search size={17} aria-hidden="true" />
        <input bind:this={input} value={query} oninput={event => edit(event.currentTarget.value)} onkeydown={keys}
          aria-label="Search all notes" role={layout === 'list' ? 'combobox' : 'searchbox'} aria-autocomplete={layout === 'list' ? 'list' : undefined}
          aria-controls="note-search-hits" aria-expanded={layout === 'list' ? hits.length > 0 : undefined}
          aria-activedescendant={layout === 'list' && hits.length ? `note-hit-${active}` : undefined}
          placeholder="Search all notes…" maxlength="500" autocomplete="off" spellcheck="false" />
        {#if query}<button type="button" class="icon-button" aria-label="Clear search" title="Clear search" onclick={() => { edit(''); focus(); }}><X size={15} aria-hidden="true" /></button>{/if}
        <button type="button" class="icon-button" aria-label="Match case" title="Match case" aria-pressed={matchCase} onclick={() => onOptions({ matchCase: !matchCase })}><CaseSensitive size={18} aria-hidden="true" /></button>
        <button type="button" class="icon-button" aria-label="Add search filter" title="Add filter" aria-haspopup="menu" onclick={filterMenu}><ListFilter size={16} aria-hidden="true" /></button>
      </div>
      <div class="search-layout" role="group" aria-label="Result layout">
        <button type="button" aria-label="Show as list" title="List" aria-pressed={layout === 'list'} onclick={() => chooseLayout('list')}><List size={16} aria-hidden="true" /></button>
        <button type="button" aria-label="Show as gallery" title="Gallery" aria-pressed={layout === 'gallery'} onclick={() => chooseLayout('gallery')}><LayoutGrid size={15} aria-hidden="true" /></button>
      </div>
    </div>
    <div class="search-summary"><p role="status" class:error>{#if error}{error}{:else if !query.trim()}Search words, "phrases" or /regex/, or add a filter{:else if busy && !hits.length}Searching…{:else if !hits.length}No matches{:else}{truncated ? 'First ' : ''}{hits.length} {hits.length === 1 ? 'match' : 'matches'} in {hitsByNote.size} {hitsByNote.size === 1 ? 'note' : 'notes'}{/if}</p>
      <button type="button" class="search-sort" aria-label={`Sort results: ${searchSortLabel(sort)}`} aria-haspopup="menu" title="Sort results" onclick={sortMenu}><ArrowDownUp size={13} aria-hidden="true" /> {searchSortLabel(sort)}</button>
    </div>
  </header>
  <div class="search-results" bind:this={frame} data-main-scroll data-gallery-scroll aria-busy={busy}
    onwheel={() => { restoreScroll = undefined; }}>
    {#if layout === 'gallery'}
      <div id="note-search-hits">
        {#if hits.length}
          <VaultGallery tab={undefined} {folder} {cardSize} {readPreview} {readImage} {readAttachment} busy={opening}
            search={{ patterns, hits: hitsByNote, choose }}
            onFolder={() => {}} onNote={() => {}} onDrag={event => event.preventDefault()}
            onMenu={(event, target) => { if (target.noteId) onMenu(event, target.noteId); }} />
        {/if}
      </div>
    {:else}
      <div id="note-search-hits" class="search-list" role="listbox" aria-label="Search results">
        {#each hits as hit, index (`${hit.id}:${hit.line}:${!!hit.snippet}`)}
          <button type="button" id={`note-hit-${index}`} role="option" tabindex="-1" aria-selected={index === active}
            onclick={event => choose(hit, event)} oncontextmenu={event => onMenu(event, hit.id)}>
            <FileText size={15} aria-hidden="true" />
            <span class="hit-text"><strong><SearchText text={hit.title} ranges={hit.titleRanges} /></strong>{#if hit.snippet}<small><SearchText text={hit.snippet} ranges={hit.ranges} /></small>{/if}</span>
            <samp>{hit.snippet ? `Ln ${hit.line}` : hit.group}</samp>
          </button>
        {/each}
      </div>
    {/if}
  </div>
</section>

<style>
  .note-search { display: flex; flex: 1; flex-direction: column; min-width: 0; min-height: 0; background: var(--paper); }
  header { flex: none; padding: calc(var(--workspace-top-edge) + 6px) clamp(16px, 4cqw, 56px) 8px; border-block-end: 1px solid var(--line); }
  .search-tools, .search-summary, .search-list { width: 100%; max-width: 760px; margin-inline: auto; }
  .search-tools { display: flex; align-items: center; gap: 10px; }
  .search-field { display: flex; flex: 1; align-items: center; gap: 10px; min-width: 0; height: 42px; padding: 0 6px 0 14px; border: 1px solid var(--line); border-radius: 12px; background: var(--raised); color: var(--muted); }
  .search-field:focus-within { border-color: var(--ring); box-shadow: 0 0 0 2px var(--teal-wash); }
  .search-field > :global(svg) { flex: none; }
  .search-field input { flex: 1; min-width: 0; height: 100%; padding: 0; border: 0; outline: none; background: none; color: var(--ink); font-size: 15px; }
  .search-field input::placeholder { color: var(--faint); opacity: 1; }
  .search-layout { display: flex; flex: none; gap: 3px; height: 42px; padding: 4px; border: 1px solid var(--line); border-radius: 12px; background: var(--inset); }
  .search-layout button { display: grid; place-items: center; width: 34px; border-radius: 8px; color: var(--muted); }
  .search-layout button:hover { color: var(--ink); }
  .search-layout button[aria-pressed='true'] { background: var(--teal-wash); color: var(--teal); }
  .search-field .icon-button[aria-pressed='true'] { background: var(--teal-wash); color: var(--teal); }
  .search-summary { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-height: 26px; margin-block-start: 6px; padding-inline: 15px 0; color: var(--muted); font-size: 12px; }
  .search-summary p { min-width: 0; margin: 0; overflow-wrap: anywhere; }
  .search-summary .error { color: var(--danger); }
  .search-sort { display: flex; flex: none; align-items: center; gap: 6px; min-height: 26px; padding: 0 9px; border-radius: 7px; color: var(--muted); }
  .search-sort:hover { background: var(--teal-wash); color: var(--ink); }
  .search-results { --workspace-top-edge: 0px; flex: 1; min-height: 0; padding-block-start: 8px; overflow: auto; overscroll-behavior: contain; scrollbar-gutter: stable both-edges; }
  .search-list { padding: 0 12px 36px; }
  .search-list button { display: flex; align-items: baseline; gap: 10px; width: 100%; padding: 9px 10px; border-radius: 9px; text-align: start; }
  .search-list button:hover { background: var(--inset); }
  .search-list button[aria-selected='true'] { background: var(--teal-wash); }
  .search-list button > :global(svg) { flex: none; align-self: flex-start; margin-block-start: 2px; color: var(--faint); }
  .hit-text { display: grid; flex: 1; gap: 3px; min-width: 0; overflow-wrap: anywhere; }
  .hit-text strong { color: var(--ink); font-size: 14px; font-weight: 620; }
  .hit-text small { color: var(--muted); font-size: 12.5px; line-height: 1.5; }
  samp { flex: none; color: var(--faint); font: 11px var(--font); font-variant-numeric: tabular-nums; }
</style>
