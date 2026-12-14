<script lang="ts">
  import { ChevronRight, FileText, Folder } from 'lucide-svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import type { NoteSummary } from './native';
  import { baseName, type VaultFolder } from './vault-tree';
  import { galleryExcerpt, type GalleryLine } from './gallery-preview';
  import { sanitizedSvg } from './svg-preview';

  type NotePreview = { lines: GalleryLine[]; imageUrl?: string };

  let { folder: current, readPreview, readImage, onFolder, onNote, busy }: {
    folder: VaultFolder;
    readPreview: (id: string) => Promise<string>;
    readImage: (id: string, path: string, wiki: boolean) => Promise<ArrayBuffer>;
    onFolder: (path: string) => void;
    onNote: (id: string) => void;
    busy: boolean;
  } = $props();
  const snippets = new SvelteMap<string, NotePreview | null>();
  const pending = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;
  const previewKey = (note: NoteSummary) => `${note.id}:${note.modifiedMs}:${note.title}`;
  const size = (folder: VaultFolder) => folder.folders.length + folder.notes.length;

  function loadVisible(node: HTMLElement, note: NoteSummary) {
    let mounted = true;
    let imageUrl: string | undefined;
    const key = previewKey(note);
    async function read() {
      if (snippets.has(key)) return;
      let lines: GalleryLine[];
      try { lines = galleryExcerpt(await readPreview(note.id), note.title); }
      catch { if (mounted) snippets.set(key, null); return; }
      if (!mounted) return;
      snippets.set(key, { lines });
      const image = lines.find(line => line.kind === 'image')?.image;
      if (!image) return;
      try {
        const bytes = await readImage(note.id, image.path, image.wiki);
        if (!mounted) return;
        imageUrl = URL.createObjectURL(new Blob([image.mime === 'image/svg+xml' ? sanitizedSvg(bytes) : bytes], { type: image.mime }));
        snippets.set(key, { lines, imageUrl });
      } catch { /* Leave the excerpt and image label in place. */ }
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
    return { destroy() {
      mounted = false;
      pending.delete(node);
      observer?.unobserve(node);
      if (imageUrl) URL.revokeObjectURL(imageUrl);
      snippets.delete(key);
    } };
  }
</script>

{#snippet folderContents(folder: VaultFolder)}
  {@const limit = 4}
  {@const shownFolders = folder.folders.slice(0, limit)}
  {@const shownNotes = folder.notes.slice(0, limit - shownFolders.length)}
  {@const remainder = size(folder) - shownFolders.length - shownNotes.length}
  {#each shownFolders as child (child.path)}
    <span class="folder-entry"><Folder size={13} /><span>{baseName(child.path)}</span></span>
  {/each}
  {#each shownNotes as note (note.id)}
    <span class="folder-entry"><FileText size={13} /><span>{note.title}</span></span>
  {/each}
  {#if remainder}<span class="folder-more">+{remainder} more</span>{/if}
{/snippet}

<section class="gallery" aria-label="Vault gallery" aria-busy={busy}>
  {#if size(current)}
    <div class="gallery-grid">
      {#each current.folders as folder (folder.path)}
        <button class="gallery-card folder-card" type="button" data-gallery-folder={folder.path} aria-label={`Open folder ${baseName(folder.path)}`}
          onclick={() => { if (!busy) onFolder(folder.path); }}>
          <span class="card-label"><Folder size={17} /><strong>{baseName(folder.path)}</strong><ChevronRight size={14} /></span>
          <span class="folder-preview" aria-hidden="true">
            {#if size(folder)}{@render folderContents(folder)}{:else}<span class="placeholder">Empty folder</span>{/if}
          </span>
        </button>
      {/each}
      {#each current.notes as note (previewKey(note))}
        {@const excerpt = snippets.get(previewKey(note))}
        <button class="gallery-card note-card" type="button" data-gallery-note={note.id} aria-label={`Open note ${note.title}`}
          use:loadVisible={note} onclick={() => { if (!busy) onNote(note.id); }}>
          <span class="card-label"><strong>{note.title}</strong></span>
          <span class="note-preview" aria-hidden="true">
            {#if excerpt?.lines.length}
              {#each excerpt.lines as line}
                {#if line.kind === 'image' && excerpt.imageUrl}
                  <span class:wb-image-invert={line.image.invert}><img class="gallery-image" src={excerpt.imageUrl} alt={line.text} decoding="async"
                    onerror={() => snippets.set(previewKey(note), { lines: excerpt.lines })} /></span>
                {:else}
                  <span class:heading={line.kind === 'heading'} class:quote={line.kind === 'quote'}>{line.text}</span>
                {/if}
              {/each}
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
  .gallery { max-width: 1440px; margin-inline: auto; padding: 16px clamp(16px, 4cqw, 56px) 36px; }
  .card-label strong, .folder-entry > span { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .card-label :global(svg), .folder-entry :global(svg) { flex: none; }
  .gallery-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 208px), 1fr)); gap: 14px; }
  .gallery-card { display: flex; flex-direction: column; min-width: 0; height: 192px; padding: 15px 16px; gap: 10px; text-align: start; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--raised); box-shadow: 0 2px 5px #0001; }
  .gallery-card:hover { border-color: var(--ring); box-shadow: 0 4px 10px #0002; }
  .card-label { display: flex; align-items: center; min-width: 0; gap: 7px; color: var(--ink); }
  .card-label strong { flex: 1; font-size: 15px; font-weight: 650; line-height: 1.3; }
  .card-label :global(svg), .folder-entry :global(svg) { color: var(--faint); }
  .folder-card { background: color-mix(in srgb, var(--raised) 94%, var(--teal) 6%); }
  .folder-card .card-label :global(svg:first-child) { color: var(--teal); }
  .folder-preview, .note-preview { min-height: 0; flex: 1; overflow: hidden; color: var(--muted); }
  .folder-preview { display: flex; flex-direction: column; gap: 5px; font-size: 12px; line-height: 16px; }
  .folder-entry { display: flex; align-items: center; gap: 7px; }
  .folder-more, .placeholder { color: var(--faint); font-size: 11px; }
  .folder-more { padding-inline-start: 20px; }
  .note-preview { display: block; font-size: 13px; line-height: 1.45; }
  .note-preview > span { display: block; margin-block-end: 4px; overflow-wrap: anywhere; }
  .note-preview .heading { color: var(--ink); font-weight: 650; }
  .gallery-image { display: block; width: auto; height: auto; max-width: 100%; max-height: 84px; border-radius: 4px; }
  .quote { border-inline-start: 2px solid var(--teal); padding-inline-start: 6px; }
  .preview-skeleton i { display: block; width: 75%; height: 3px; margin-block: 9px; border-radius: 2px; background: var(--line); }
  .preview-skeleton i:last-child { width: 48%; }
  .empty { display: grid; justify-items: center; gap: 8px; padding: 56px 10px; border: 1px dashed var(--line); border-radius: 16px; color: var(--muted); text-align: center; }
  .empty strong { color: var(--ink); }
</style>
