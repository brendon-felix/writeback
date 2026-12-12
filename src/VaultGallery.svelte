<script lang="ts">
  import { ArrowUp, ChevronRight, FileText, Folder } from 'lucide-svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { NoteSummary } from './native';
  import { ancestors, baseName, buildVaultTree, type VaultFolder } from './vault-tree';
  import { galleryExcerpt, type GalleryLine } from './gallery-preview';

  let { name, path, folders, notes, readPreview, onFolder, onNote, onUp, busy }: {
    name: string; path: string; folders: string[]; notes: NoteSummary[];
    readPreview: (id: string) => Promise<string>;
    onFolder: (path: string, card: HTMLElement) => void;
    onNote: (id: string, card: HTMLElement) => void;
    onUp: () => void; busy: boolean;
  } = $props();

  const tree = $derived(buildVaultTree(folders, notes));
  const current = $derived([...ancestors(path).reverse(), ...(path ? [path] : [])]
    .reduce((node, child) => node.folders.find(folder => folder.path === child) ?? node, tree));
  const crumbs = $derived([name, ...path.split('/').filter(Boolean)]);
  const snippets = new SvelteMap<string, GalleryLine[] | null>();
  const pending = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;
  const previewKey = (note: NoteSummary) => `${note.id}:${note.modifiedMs}`;
  const size = (folder: VaultFolder) => folder.folders.length + folder.notes.length;

  function loadVisible(node: HTMLElement, note: NoteSummary) {
    let mounted = true;
    const key = previewKey(note);
    async function read() {
      if (snippets.has(key)) return;
      try {
        const lines = galleryExcerpt(await readPreview(note.id));
        if (mounted) snippets.set(key, lines);
      } catch { if (mounted) snippets.set(key, null); }
    }
    if (typeof IntersectionObserver === 'undefined') void read();
    else {
      observer ??= new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
          const load = pending.get(entry.target);
          pending.delete(entry.target);
          observer?.unobserve(entry.target);
          load?.();
        }
      }, { root: node.closest('[data-gallery-scroll]'), rootMargin: '100px 0px' });
      pending.set(node, () => { void read(); });
      observer.observe(node);
    }
    return { destroy() { mounted = false; pending.delete(node); observer?.unobserve(node); snippets.delete(key); } };
  }
</script>

{#snippet miniature(folder: VaultFolder, depth: number)}
  {@const limit = depth ? 2 : 4}
  {@const shownFolders = folder.folders.slice(0, depth ? 1 : 2)}
  {@const shownNotes = folder.notes.slice(0, limit - shownFolders.length)}
  {@const remainder = size(folder) - shownFolders.length - shownNotes.length}
  <span class="mini-grid" class:inner={depth > 0}>
    {#each shownFolders as child (child.path)}
      <span class="mini mini-folder">
        <span class="mini-label"><Folder size={11} /><span>{baseName(child.path)}</span></span>
        {#if !depth && size(child)}{@render miniature(child, depth + 1)}{/if}
      </span>
    {/each}
    {#each shownNotes as note (note.id)}
      <span class="mini mini-note"><span class="mini-label"><FileText size={11} /><span>{note.title}</span></span><i></i><i></i></span>
    {/each}
    {#if remainder}<span class="mini-more">+{remainder} more</span>{/if}
  </span>
{/snippet}

<section class="gallery" aria-label="Vault gallery" aria-busy={busy}>
  <header class="gallery-header">
    <div>
      <div class="gallery-path" aria-label="Current folder path">
        <span>Gallery</span>
        {#each crumbs.slice(0, -1) as crumb}
          <ChevronRight size={12} aria-hidden="true" /><span>{crumb}</span>
        {/each}
      </div>
      <h1 tabindex="-1" data-gallery-heading>{crumbs.at(-1)}</h1>
    </div>
    {#if path}
      <button class="gallery-up" aria-label="Up one level" title="Up one level" onclick={() => { if (!busy) onUp(); }}><ArrowUp size={17} /></button>
    {/if}
    <span class="gallery-count">{size(current)} {size(current) === 1 ? 'item' : 'items'}</span>
  </header>
  {#if size(current)}
    <div class="gallery-grid">
      {#each current.folders as folder (folder.path)}
        <button class="gallery-card folder-card" type="button" data-gallery-folder={folder.path} aria-label={`Open folder ${baseName(folder.path)}`}
          onclick={event => { if (!busy) onFolder(folder.path, event.currentTarget); }}>
          <span class="card-label"><Folder size={17} /><strong>{baseName(folder.path)}</strong><ChevronRight size={14} /></span>
          <span class="folder-preview" aria-hidden="true">
            {#if size(folder)}{@render miniature(folder, 0)}{:else}<span class="placeholder">Empty folder</span>{/if}
          </span>
        </button>
      {/each}
      {#each current.notes as note (previewKey(note))}
        {@const excerpt = snippets.get(previewKey(note))}
        <button class="gallery-card note-card" type="button" data-gallery-note={note.id} aria-label={`Open note ${note.title}`}
          use:loadVisible={note} onclick={event => { if (!busy) onNote(note.id, event.currentTarget); }}>
          <span class="card-label"><FileText size={17} /><strong>{note.title}</strong></span>
          <span class="note-preview" aria-hidden="true">
            {#if excerpt?.length}
              {#each excerpt as line}<span class:heading={line.kind === 'heading'} class:quote={line.kind === 'quote'}>{line.text}</span>{/each}
            {:else if excerpt === null}<span class="placeholder">Preview unavailable</span>
            {:else if excerpt}<span class="placeholder">No text to preview</span>
            {:else}<span class="preview-skeleton"><i></i><i></i><i></i></span>{/if}
          </span>
        </button>
      {/each}
    </div>
  {:else}
    <div class="empty"><Folder size={25} aria-hidden="true" /><strong>This folder is empty</strong><span>Notes and folders will appear here.</span></div>
  {/if}
</section>

<style>
  .gallery { max-width: 1440px; margin-inline: auto; padding: 21px clamp(16px, 4cqw, 56px) 36px; }
  .gallery-header { display: flex; align-items: end; gap: 12px; margin-bottom: 22px; min-width: 0; }
  .gallery-header > div { flex: 1; min-width: 0; }
  .gallery-path { display: flex; align-items: center; gap: 4px; color: var(--faint); font-size: 11px; font-weight: 600; }
  .gallery-path span, h1, .card-label strong, .mini-label span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .gallery-path :global(svg), .card-label :global(svg), .mini-label :global(svg) { flex: none; }
  h1 { margin: 2px 0 0; font-size: clamp(24px, 4cqw, 38px); line-height: 1.15; letter-spacing: -.035em; }
  h1:focus { outline: none; }
  .gallery-count { color: var(--faint); flex: none; padding-block-end: 3px; font-size: 12px; }
  .gallery-up { order: -1; display: grid; place-items: center; align-self: end; width: 38px; height: 38px; flex: none; border: 1px solid var(--line); background: var(--raised); border-radius: 12px; }
  .gallery-up:hover { background: var(--teal-wash); }
  .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 208px), 1fr)); gap: 14px; }
  .gallery-card { display: flex; flex-direction: column; min-width: 0; height: 192px; padding: 13px; gap: 10px; text-align: start; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--raised); box-shadow: 0 2px 5px #0001; transition: border-color .14s, box-shadow .14s; }
  .gallery-card:hover { border-color: var(--ring); box-shadow: 0 4px 10px #0002; }
  .card-label { display: flex; align-items: center; min-width: 0; gap: 7px; color: var(--ink); }
  .card-label strong { flex: 1; font-size: 13px; font-weight: 650; }
  .card-label :global(svg) { color: var(--faint); }
  .folder-card { background: color-mix(in srgb, var(--raised) 90%, var(--teal) 10%); }
  .folder-card .card-label :global(svg:first-child) { color: var(--teal); }
  .folder-preview, .note-preview { display: block; min-height: 0; flex: 1; overflow: hidden; border-radius: 9px; }
  .folder-preview { padding: 6px; background: color-mix(in srgb, var(--inset) 70%, transparent); }
  .mini-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 5px; }
  .mini-grid.inner { gap: 2px; margin-top: 3px; }
  .mini { display: block; min-width: 0; padding: 4px 5px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); }
  .mini-folder { background: color-mix(in srgb, var(--paper) 86%, var(--teal) 14%); }
  .mini-label { display: flex; align-items: center; gap: 3px; font-size: 10px; color: var(--muted); }
  .inner .mini { padding: 1px 2px; }
  .inner .mini-label { font-size: 8px; }
  .inner .mini-label :global(svg) { display: none; }
  .mini-more { grid-column: 1 / -1; color: var(--faint); font-size: 10px; }
  .inner .mini-more { font-size: 8px; }
  i { display: block; width: 75%; height: 2px; margin-top: 3px; border-radius: 2px; background: var(--line); }
  i:last-child { width: 48%; }
  .note-preview { padding: 7px 8px; background: var(--paper); color: var(--muted); font-size: 12px; line-height: 1.45; }
  .note-preview > span { display: block; margin-block-end: 4px; overflow-wrap: anywhere; }
  .note-preview .heading { color: var(--ink); font-weight: 700; font-size: 13px; }
  .quote { border-inline-start: 2px solid var(--teal); padding-inline-start: 6px; }
  .placeholder { color: var(--faint); font-size: 11px; }
  .folder-preview .placeholder { display: grid; place-items: center; height: 100%; }
  .preview-skeleton i { margin-block: 9px; height: 3px; }
  .empty { display: grid; justify-items: center; gap: 8px; padding: 56px 10px; border: 1px dashed var(--line); border-radius: 16px; color: var(--muted); text-align: center; }
  .empty strong { color: var(--ink); }
  @media (prefers-reduced-motion: reduce) { .gallery-card { transition: none; } }
</style>
