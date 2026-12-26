<script lang="ts">
  import { ChevronRight, FileText, Folder } from 'lucide-svelte';
  import GalleryAttachment from './GalleryAttachment.svelte';
  import { attachmentTab } from './attachment-tab';
  import TableExcerpt from './TableExcerpt.svelte';
  import { parseDelimited, tableDelimiter, type Delimiter } from './delimited-table';
  import { SvelteMap } from 'svelte/reactivity';
  import type { NoteHit, NoteSummary } from './native';
  import SearchText from './SearchText.svelte';
  import { highlightPreviews } from './search-highlight';
  import { baseName, treeRange, type VaultFolder, type VaultTarget } from './vault-tree';
  import { galleryExcerpt, type GalleryInline, type GalleryLine } from './gallery-preview';
  import { calloutIcon, type CalloutKind } from './callout-icons';
  import { calloutAttributes } from './callouts';
  import { highlightGalleryCode } from './gallery-code';
  import { gallerySizePreset, type GallerySize } from './gallery-size';
  import { galleryGap, galleryTracks, packGallery } from './gallery-masonry';
  import { fitGalleryPreview } from './gallery-cutoff';
  import { renderSafeHtml } from './html-preview';
  import { mathElement } from './preview-widgets';
  import { sanitizedSvg } from './svg-preview';
  import { refreshQueue } from './refresh-queue';
  import { sameBytes, type Held } from './preview-cache';
  import { notePreviews, type CachedNote, type NotePreview } from './note-previews';
  import { trackImageBackground } from './image-appearance';
  import { taskAppearance } from './tasks';
  import { textFormat, isSourceFile, formatLabel, type SourceFormat } from './source-formats';

  // Cards are buttons, so nothing inside them may take focus or clicks.
  function galleryHtml(node: HTMLElement, html: string) {
    const update = (source: string) => {
      const content = renderSafeHtml(node.ownerDocument, source, { noteFormatting: true });
      for (const link of content.querySelectorAll('[data-web-link]')) {
        for (const name of ['data-web-link', 'role', 'tabindex']) link.removeAttribute(name);
        link.classList.add('wb-web-link');
      }
      node.replaceChildren(content);
    };
    node.inert = true;
    update(html);
    return { update };
  }
  function calloutGlyph(node: HTMLElement, kind: CalloutKind | 'disclosure') {
    const update = (next: CalloutKind | 'disclosure') => node.replaceChildren(calloutIcon(node.ownerDocument, next));
    update(kind);
    return { update };
  }
  type PreviewRequest = { id: string; title: string; modifiedMs: number; attachment?: boolean; format?: SourceFormat; delimiter?: Delimiter; previewKey?: string };

  let { folder: current, cardSize, readPreview, readImage, readAttachment, onFolder, onNote, onMenu, onDrag, tab, busy, search }: {
    folder: VaultFolder;
    cardSize: GallerySize;
    readPreview: (id: string) => Promise<string>;
    readImage: (id: string, path: string, wiki: boolean) => Promise<ArrayBuffer>;
    readAttachment: (path: string) => Promise<ArrayBuffer>;
    onFolder: (path: string) => void;
    onNote: (id: string) => void;
    onMenu: (event: MouseEvent | KeyboardEvent, target: VaultTarget, selection?: VaultTarget[]) => void;
    onDrag: (event: DragEvent, items: VaultTarget[]) => void;
    tab: string | undefined;
    busy: boolean;
    search?: { patterns: RegExp[]; hits: ReadonlyMap<string, NoteHit[]>; choose: (hit: NoteHit, event: MouseEvent) => void };
  } = $props();
  const galleryId = $props.id();
  const folderTarget = (path: string): VaultTarget => ({ path, entry: 'folder' });
  const noteTarget = (note: NoteSummary): VaultTarget => ({ path: note.path!, entry: 'note', noteId: note.id });
  const cards = $derived([...current.folders.map(folder => folderTarget(folder.path)), ...current.notes.map(noteTarget)]);
  let selection = $state.raw<{ tab: string | undefined; folder: string; paths: ReadonlySet<string>; anchor: string }>();
  const here = $derived(selection?.tab === tab && selection?.folder === current.path ? selection : undefined);
  const selected = $derived(cards.filter(card => here?.paths.has(card.path)));
  const selectedPaths = $derived(new Set(selected.map(card => card.path)));

  $effect(() => {
    if (!here) return;
    if (selected.length !== here.paths.size) select(selectedPaths, here.anchor);
  });

  function select(paths: Iterable<string>, anchor: string) {
    selection = { tab, folder: current.path, paths: new Set(paths), anchor };
  }
  export function clearSelection() {
    const hadSelection = selected.length > 0;
    selection = undefined;
    return hadSelection;
  }
  function toggle(path: string) {
    const next = new Set(selectedPaths);
    if (next.has(path)) next.delete(path); else next.add(path);
    select(next, path);
  }
  function activate(event: MouseEvent, target: VaultTarget) {
    if (busy) return;
    if (search) {
      const hits = search.hits.get(target.noteId ?? '');
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-hit]') : undefined;
      const hit = hits?.[Number(row?.dataset.hit ?? 0)];
      if (hit) search.choose(hit, event);
      return;
    }
    if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey) {
      if (event.getModifierState('AltGraph')) return;
      if (event.shiftKey) {
        const anchor = here?.anchor ?? target.path;
        select(treeRange(cards, anchor, target.path), anchor);
      } else toggle(target.path);
      (event.currentTarget as HTMLElement).focus({ preventScroll: true });
      return;
    }
    clearSelection();
    if (target.entry === 'folder') onFolder(target.path);
    else if (target.noteId) onNote(target.noteId);
  }
  function targets(target: VaultTarget) {
    return selectedPaths.has(target.path) ? selected : [target];
  }
  function cardDrag(event: DragEvent, target: VaultTarget) {
    if (busy) { event.preventDefault(); return; }
    const items = targets(target);
    if (!selectedPaths.has(target.path)) clearSelection();
    onDrag(event, items);
  }
  function cardKeys(event: KeyboardEvent, target: VaultTarget) {
    if (busy || event.isComposing || event.getModifierState('AltGraph')) return;
    if (search) { cardMenu(event, target); return; }
    const mac = /Mac/.test(navigator.platform);
    const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    if (!event.altKey && !event.shiftKey && mod && event.key.toLowerCase() === 'a') {
      event.preventDefault();
      select(cards.map(card => card.path), target.path);
    } else if (event.key === ' ' && !event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) toggle(target.path);
    } else cardMenu(event, target);
  }
  function cardMenu(event: MouseEvent | KeyboardEvent, target: VaultTarget) {
    if (event instanceof KeyboardEvent && (event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        !(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10'))) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy || event instanceof KeyboardEvent && event.repeat) return;
    const items = targets(target);
    if (!selectedPaths.has(target.path)) clearSelection();
    onMenu(event, target, items.length > 1 ? items : undefined);
  }
  const snippets = new SvelteMap<string, NotePreview | null>();
  const pending = new Map<Element, () => void>();
  let observer: IntersectionObserver | undefined;
  const size = (folder: VaultFolder) => folder.folders.length + folder.notes.length;

  function folderSummary({ notes, folders }: VaultFolder) {
    const count = (total: number, name: string) => `${total} ${name}${total === 1 ? '' : 's'}`;
    const noun = notes.some(note => note.attachment || isSourceFile(note.path)) ? 'file' : 'note';
    return [notes.length && count(notes.length, noun), folders.length && count(folders.length, 'subfolder')]
      .filter(Boolean).join(' · ') || 'Empty folder';
  }

  // Stacks deepen with the logarithm of the item count: 1, 2, 3, 3, 3, 4 ... 16 items make 5 layers.
  const maxFolderDepth = 8;
  const folderDepth = (folder: VaultFolder) => size(folder) ? Math.min(maxFolderDepth, Math.round(1 + Math.log2(size(folder)))) : 0;
  function recentFolderFiles(folder: VaultFolder, limit = folderDepth(folder)) {
    return [...folder.notes].sort((a, b) => b.modifiedMs - a.modifiedMs).slice(0, limit);
  }
  // Recent files come first; subfolders fill the remaining places in the stack.
  function previewFolders({ folders, notes }: VaultFolder, limit: number) {
    return folders.slice(0, Math.max(0, limit - notes.length));
  }
  // A few untitled cards peek out of each subfolder, in the same order as its own preview.
  function nestedItems(folder: VaultFolder) {
    const limit = Math.min(3, folderDepth(folder));
    return { files: recentFolderFiles(folder, limit), folders: previewFolders(folder, limit) };
  }
  function captionBelow(path: string) {
    const kind = attachmentTab(path)?.kind;
    return kind === 'image' || kind === 'pdf';
  }
  const folderKey = (folder: VaultFolder) => `folder:${folder.path}`;
  const noteKey = (note: NoteSummary) => `note:${note.id}`;
  const cardHeights = new SvelteMap<string, number>();
  const measuredCards = new Map<Element, string>();
  let resizeObserver: ResizeObserver | undefined;
  let gridWidth = $state(0);
  const tracks = $derived(galleryTracks(gridWidth, gallerySizePreset(cardSize).width));
  const layout = $derived(packGallery([
    ...current.folders.map(folder => cardHeights.get(folderKey(folder)) ?? 96),
    ...current.notes.map(note => cardHeights.get(noteKey(note)) ?? 96),
  ], tracks.columns));

  function measureCard(node: HTMLElement, key: string) {
    resizeObserver ??= new ResizeObserver(entries => {
      for (const entry of entries) {
        const key = measuredCards.get(entry.target);
        if (key !== undefined) cardHeights.set(key, entry.borderBoxSize?.[0]?.blockSize ?? (entry.target as HTMLElement).offsetHeight);
      }
    });
    measuredCards.set(node, key);
    resizeObserver.observe(node, { box: 'border-box' });
    return { destroy() {
      resizeObserver?.unobserve(node);
      measuredCards.delete(node);
      cardHeights.delete(key);
    } };
  }

  function renderMath(node: HTMLElement, initial: { text: string; display: boolean }) {
    let shown: string | undefined;
    function update({ text, display }: { text: string; display: boolean }) {
      if (text === shown) return;
      shown = text;
      node.replaceChildren(mathElement(node.ownerDocument, text, display, 'span'));
    }
    update(initial);
    return { update };
  }

  function loadVisible(node: HTMLElement, request: PreviewRequest) {
    if (request.attachment) return;
    const id = request.id;
    const key = request.previewKey ?? id;
    let mounted = true;
    let visibleOnce = false;
    let text = '';
    const cacheKey = () => `${id}\n${request.title}`;
    // Show what an earlier visit left, then check it when the card is in view.
    let held: Held<CachedNote> | undefined = notePreviews.acquire(cacheKey());
    if (held) snippets.set(key, held.value.preview);
    function publish(preview: NotePreview, image?: ArrayBuffer) {
      const previous = held;
      const { imageUrl } = preview;
      held = notePreviews.put(cacheKey(), { text, preview, image }, text.length * 2 + (image?.byteLength ?? 0) * 2 + 2048,
        imageUrl ? () => URL.revokeObjectURL(imageUrl) : undefined);
      snippets.set(key, preview);
      notePreviews.release(previous);
    }
    async function read() {
      const current = request;
      const isCurrent = () => mounted;
      let lines: GalleryLine[];
      try {
        text = await readPreview(id);
        if (!isCurrent()) return;
        // Touching a file without changing it need not redraw the card.
        const shown = snippets.get(key);
        if (shown && text === held?.value.text && !shown.lines.some(line => line.kind === 'image')) return;
        if (current.format && current.format !== 'markdown') {
          if (current.delimiter) {
            try {
              const { rows } = parseDelimited(text, current.delimiter, 6);
              if (rows.length) { publish({ lines: [], table: rows.map(row => row.cells.slice(0, 5).map(cell => cell.value.slice(0, 120))) }); return; }
            } catch { /* Use the literal excerpt for malformed table files. */ }
          }
          const maxLines = current.format === 'text' ? 7 : 11;
          const excerpt = text.slice(0, 1800).replace(/^(?:[\t ]*\r?\n)+/, '').split(/\r?\n/).slice(0, maxLines).join('\n').trimEnd();
          publish({ lines: [], source: { text: excerpt, format: current.format } });
          return;
        }
        lines = galleryExcerpt(text, current.title);
      }
      catch { if (isCurrent() && !snippets.has(key)) snippets.set(key, null); return; }
      if (!isCurrent()) return;
      const image = lines.find(line => line.kind === 'image')?.image;
      if (!image) { publish({ lines }); return; }
      // Keep the existing preview and its measured height during a refresh.
      if (!snippets.get(key)) snippets.set(key, { lines });
      try {
        const bytes = await readImage(id, image.path, image.wiki);
        if (!isCurrent()) return;
        if (snippets.get(key)?.imageUrl && text === held?.value.text && sameBytes(held.value.image, bytes)) return;
        const url = URL.createObjectURL(new Blob([image.mime === 'image/svg+xml' ? sanitizedSvg(bytes) : bytes], { type: image.mime }));
        publish({ lines, imageUrl: url }, bytes);
      } catch { if (isCurrent()) publish({ lines }); }
    }
    const queue = refreshQueue(read);
    const show = () => { visibleOnce = true; queue.request(); };
    if (typeof IntersectionObserver === 'undefined') show();
    else {
      observer ??= new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
          const load = pending.get(entry.target);
          pending.delete(entry.target);
          observer?.unobserve(entry.target);
          load?.();
        }
      }, { root: node.closest('[data-gallery-scroll]'), rootMargin: '100px 0px' });
      pending.set(node, show);
      observer.observe(node);
    }
    return {
      update(next: PreviewRequest) {
        if (next.title === request.title && next.modifiedMs === request.modifiedMs) return;
        request = next;
        if (visibleOnce) queue.request();
      },
      destroy() {
        mounted = false;
        queue.stop();
        pending.delete(node);
        observer?.unobserve(node);
        notePreviews.release(held);
        snippets.delete(key);
      },
    };
  }
</script>

{#snippet inlineContent({ text, inline }: { text: string; inline?: GalleryInline[] })}
  {#if inline}
    {#each inline as part}
      {#if part.kind === 'math'}<span use:renderMath={{ text: part.text, display: false }}></span>
      {:else if part.kind === 'html'}<span class="wb-rendered-html" use:galleryHtml={part.html}></span>
      {:else if part.kind === 'code'}<code class="wb-inline-code">{part.text}</code>
      {:else if part.kind === 'external-link'}<span class="wb-web-link">{@render inlineContent(part)}</span>
      {:else if part.kind === 'markdown-link' || part.kind === 'wiki-link'}<span class="wb-wiki" class:gallery-wiki-link={part.kind === 'wiki-link'}>{@render inlineContent(part)}</span>
      {:else if part.kind === 'strong'}<strong class="wb-strong">{@render inlineContent(part)}</strong>
      {:else if part.kind === 'emphasis'}<em class="wb-emphasis">{@render inlineContent(part)}</em>
      {:else if part.kind === 'strike'}<s class="wb-strike">{@render inlineContent(part)}</s>
      {:else if part.kind === 'highlight'}<mark class={part.color ? `wb-highlight wb-highlight-${part.color}` : 'wb-highlight'}>{@render inlineContent(part)}</mark>
      {:else}{part.text}{/if}
    {/each}
  {:else}{text}{/if}
{/snippet}

{#snippet previewBlock(line: GalleryLine, excerpt: NotePreview, id: string)}
    {@const list = line.list}
    {@const incomplete = line.listIncomplete ? '' : undefined}
    {#if line.kind === 'image' && excerpt.imageUrl}
      <span class="wb-image-appearance" class:wb-image-invert={line.image.invert} class:gallery-paragraph-gap={line.gapBefore} data-preview-list={list} data-preview-list-incomplete={incomplete}>
        <img class="gallery-image" src={excerpt.imageUrl} alt={line.text} decoding="async" draggable="false" use:trackImageBackground
          onerror={() => { if (snippets.get(id) === excerpt) snippets.set(id, { lines: excerpt.lines }); }} />
      </span>
    {:else if line.kind === 'table'}
      <span class="gallery-table" class:gallery-paragraph-gap={line.gapBefore} data-preview-list={list} data-preview-list-incomplete={incomplete}>
        {#each line.rows as row, i}
          <span class="gallery-row" class:table-heading={i === 0}>
            {#each row as cell, j}
              <span class="gallery-cell" style:text-align={line.alignments[j] || 'start'}>{@render inlineContent(cell)}</span>
            {/each}
          </span>
        {/each}
      </span>
    {:else if line.kind === 'html'}
      <span class="gallery-html wb-rendered-html" class:gallery-paragraph-gap={line.gapBefore} data-preview-prose data-preview-list={list} data-preview-list-incomplete={incomplete} use:galleryHtml={line.html}></span>
    {:else if line.kind === 'math'}
      <span class="gallery-math" class:gallery-paragraph-gap={line.gapBefore} data-preview-list={list} data-preview-list-incomplete={incomplete} use:renderMath={{ text: line.text, display: true }}></span>
    {:else if line.kind === 'code'}
      <span class="gallery-code" class:gallery-paragraph-gap={line.gapBefore} data-preview-list={list} data-preview-list-incomplete={incomplete}><code use:highlightGalleryCode={line}></code></span>
    {:else}
      {@const task = 'task' in line && line.task !== undefined ? taskAppearance(line.task) : undefined}
      <span data-preview-prose data-preview-list={list} data-preview-list-incomplete={incomplete} class:heading={line.kind === 'heading'} class:quote={line.kind === 'quote'} class:gallery-paragraph-gap={line.gapBefore} class:gallery-task={task}>
        {#if task}
          <span class="wb-task-box" data-tone={task.tone} data-filled={task.filled ? '' : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d={task.path} /></svg>
          </span>
        {/if}
        {@render inlineContent(line)}
      </span>
    {/if}
{/snippet}

{#snippet miniBody(note: NoteSummary, key: string)}
  {@const excerpt = snippets.get(key)}
  {@const image = excerpt?.lines.find(line => line.kind === 'image')}
  {#if note.attachment && note.path}
    <GalleryAttachment path={note.path} modifiedMs={note.modifiedMs} generic={note.generic} read={readAttachment} compact />
  {:else if image?.kind === 'image' && excerpt?.imageUrl}
    <span class="mini-image wb-image-appearance" class:wb-image-invert={image.image.invert}>
      <img src={excerpt.imageUrl} alt="" decoding="async" draggable="false" use:trackImageBackground
        onerror={() => { if (snippets.get(key) === excerpt) snippets.set(key, { lines: excerpt.lines }); }} />
    </span>
  {:else if excerpt?.table}
    <TableExcerpt rows={excerpt.table.slice(0, 3)} />
  {:else if excerpt?.source?.text}
    {#if excerpt.source.format === 'text'}<code class="mini-source">{excerpt.source.text}</code>
    {:else}<code class="mini-source" use:highlightGalleryCode={excerpt.source}></code>{/if}
  {:else if excerpt?.lines.length}
    {#each excerpt.lines.filter(line => line.kind !== 'image').slice(0, 4) as line}
      <span class="mini-line" class:mini-heading={line.kind === 'heading'} class:mini-callout={line.callout} class:mini-callout-head={line.callout?.head} class:mini-callout-end={line.callout?.end}
        style:--wb-callout-color={line.callout && `var(--wb-callout-${line.callout.kind}-tone)`}>{line.text}</span>
    {/each}
  {:else}
    <span class="mini-placeholder"><FileText size={15} /></span>
  {/if}
{/snippet}

<section class="gallery" class:search-gallery={search} aria-label={search ? 'Search results' : 'Vault gallery'} aria-busy={busy} use:highlightPreviews={search?.patterns}>
  <span class="sr-only" role="status">{selected.length ? `${selected.length} selected` : ''}</span>
  {#if size(current)}
    <div class="gallery-grid" bind:clientWidth={gridWidth} data-columns={tracks.columns} style:height={`${layout.height}px`}
      style:--gallery-card-width={gridWidth ? `${tracks.cardWidth}px` : '100%'}>
      {#each current.folders as folder, index (folder.path)}
        {@const position = layout.positions[index]}
        {@const target = folderTarget(folder.path)}
        {@const summaryId = `${galleryId}-folder-${index}`}
        {@const recentFiles = recentFolderFiles(folder)}
        {@const subfolders = previewFolders(folder, folderDepth(folder))}
        {@const shown = recentFiles.length + subfolders.length}
        <button class="gallery-card folder-card" class:marked={selectedPaths.has(target.path)} type="button" data-gallery-folder={folder.path}
          aria-pressed={selected.length ? selectedPaths.has(target.path) : undefined} aria-haspopup="menu" aria-label={`Open folder ${baseName(folder.path)}`} aria-describedby={summaryId}
          style:inset-inline-start={`${position.column * (tracks.cardWidth + galleryGap)}px`} style:top={`${position.top}px`}
          draggable={!busy} ondragstart={event => cardDrag(event, target)}
          use:measureCard={folderKey(folder)} onclick={event => activate(event, target)}
          oncontextmenu={event => cardMenu(event, target)} onkeydown={event => cardKeys(event, target)}>
          <span class="folder-heading">
            <span class="folder-icon" aria-hidden="true"><Folder size={21} /></span>
            <span class="folder-heading-text"><strong>{baseName(folder.path)}</strong><span class="folder-meta" id={summaryId}>{folderSummary(folder)}</span></span>
            <ChevronRight size={16} aria-hidden="true" />
          </span>
          {#if shown}
            <span class="folder-preview" style:--slots={shown} aria-hidden="true">
              <span class="folder-scene">
              {#each recentFiles as note, depth (note.id)}
                {@const key = `folder-preview:${note.id}`}
                {@const excerpt = snippets.get(key)}
                {@const image = excerpt?.lines.find(line => line.kind === 'image')}
                {@const below = !!(note.attachment && !note.generic && note.path && captionBelow(note.path))}
                <span class="folder-entry" class:caption-below={below}
                  style:--slot={depth} use:loadVisible={{ id: note.id, title: note.title, modifiedMs: note.modifiedMs,
                  attachment: note.attachment, format: note.attachment ? undefined : textFormat(note.path), delimiter: tableDelimiter(note.path), previewKey: key }}>
                  {#snippet miniTitle()}
                    <span class="folder-note-title">{isSourceFile(note.path) ? baseName(note.path!) : note.title}</span>
                  {/snippet}
                  {#if !below}{@render miniTitle()}{/if}
                  <span class="folder-entry-body" class:media={note.attachment || !!(image && excerpt?.imageUrl)}>
                    {@render miniBody(note, key)}
                  </span>
                  {#if below}{@render miniTitle()}{/if}
                </span>
              {/each}
              {#each subfolders as child, index (child.path)}
                {@const depth = recentFiles.length + index}
                {@const nested = nestedItems(child)}
                <span class="folder-entry subfolder-entry" style:--slot={depth}>
                  <span class="subfolder-top">
                    <span class="folder-note-title">{baseName(child.path)}</span>
                    {#each nested.files as note (note.id)}
                      {@const key = `nested-preview:${note.id}`}
                      <span class="nested-item" class:media={note.attachment} use:loadVisible={{ id: note.id, title: note.title, modifiedMs: note.modifiedMs,
                        attachment: note.attachment, format: note.attachment ? undefined : textFormat(note.path), delimiter: tableDelimiter(note.path), previewKey: key }}>
                        {@render miniBody(note, key)}
                      </span>
                    {/each}
                    {#each nested.folders as inner (inner.path)}<span class="nested-item nested-folder"></span>{/each}
                  </span>
                  <span class="subfolder-face"></span>
                </span>
              {/each}
              </span>
            </span>
          {/if}
        </button>
      {/each}
      {#each current.notes as note, index (note.id)}
        {@const excerpt = snippets.get(note.id)}
        {@const position = layout.positions[current.folders.length + index]}
        {@const target = noteTarget(note)}
        {@const format = note.attachment ? undefined : textFormat(note.path)}
        {@const source = format && format !== 'markdown'}
        {@const delimiter = tableDelimiter(note.path)}
        {@const label = source ? baseName(note.path!) : note.title}
        {@const hits = search?.hits.get(note.id)}
        <button class="gallery-card note-card" class:source-card={source} class:attachment-card={note.attachment} class:marked={selectedPaths.has(target.path)} type="button" data-gallery-note={note.id}
          aria-pressed={selected.length ? selectedPaths.has(target.path) : undefined} aria-haspopup="menu" aria-label={`Open ${note.attachment || source ? 'file' : 'note'} ${label}${hits ? `, ${hits.length} ${hits.length === 1 ? 'match' : 'matches'}` : ''}`}
          style:inset-inline-start={`${position.column * (tracks.cardWidth + galleryGap)}px`} style:top={`${position.top}px`}
          use:measureCard={noteKey(note)} use:loadVisible={{ id: note.id, title: note.title, modifiedMs: note.modifiedMs, attachment: note.attachment, format, delimiter }}
          draggable={!busy && !search} ondragstart={event => cardDrag(event, target)}
          onclick={event => activate(event, target)}
          oncontextmenu={event => cardMenu(event, target)} onkeydown={event => cardKeys(event, target)}>
          {#if note.attachment && note.path}
            {@const below = !note.generic && captionBelow(note.path)}
            {#snippet attachmentLabel()}
              <span class="card-label attachment-label" title={label}><strong>{label}</strong></span>
            {/snippet}
            {#if !below}{@render attachmentLabel()}{/if}
            <GalleryAttachment path={note.path} modifiedMs={note.modifiedMs} generic={note.generic} read={readAttachment} />
            {#if below}{@render attachmentLabel()}{/if}
          {:else}
          <span class="card-label" title={source ? label : undefined}><strong><SearchText text={label} ranges={hits && label === hits[0].title ? hits[0].titleRanges : undefined} /></strong>{#if delimiter}<span class="source-format">{delimiter === ',' ? 'CSV' : 'TSV'}</span>{:else if source && format !== 'text'}<span class="source-format">{formatLabel(format)}</span>{/if}</span>
          {#if hits?.some(hit => hit.snippet)}
            {@const rows = hits.map((hit, index) => ({ hit, index })).filter(({ hit }) => hit.snippet)}
            <span class="card-matches">
              {#each rows.slice(0, 3) as { hit, index } (index)}
                <span class="card-match" data-hit={index}><span><SearchText text={hit.snippet} ranges={hit.ranges} /></span><samp>Ln {hit.line}</samp></span>
              {/each}
              {#if rows.length > 3}<span class="card-more">+{rows.length - 3} more</span>{/if}
            </span>
          {/if}
          <span class="note-preview" aria-hidden="true">
            {#if excerpt?.table}
              <TableExcerpt rows={excerpt.table} />
            {:else if excerpt?.source?.text}
              {#if excerpt.source.format === 'text'}<span class="gallery-code source-preview"><code class="plain-preview">{excerpt.source.text}</code></span>
              {:else}<span class="gallery-code source-preview"><code use:highlightGalleryCode={excerpt.source}></code></span>{/if}
            {:else if excerpt?.lines.length}
              <span class="note-preview-content" use:fitGalleryPreview>
                {#each excerpt.lines as line}
                  {#if line.callout}
                    {@const { callout } = line}
                    {@const skin = calloutAttributes(callout)}
                    <span class={`gallery-callout ${skin.class}`} class:callout-start={callout.head && !callout.parents.length} class:gallery-paragraph-gap={line.gapBefore} class:gap-after={callout.gapAfter}
                      style={skin.style} data-callout={callout.kind} data-preview-list={line.list} data-preview-list-incomplete={line.listIncomplete ? '' : undefined}
                      data-preview-prose={line.kind === 'text' || line.kind === 'html' ? '' : undefined}>
                      {#if callout.head}
                        <span class="callout-title"><span class="callout-glyph" use:calloutGlyph={callout.kind}></span>{@render inlineContent(line)}{#if callout.fold}<span class="callout-glyph callout-fold" class:closed={callout.fold === 'closed'} use:calloutGlyph={'disclosure'}></span>{/if}</span>
                      {:else}{@render previewBlock(line, excerpt, note.id)}{/if}
                    </span>
                  {:else}{@render previewBlock(line, excerpt, note.id)}{/if}
                {/each}
              </span>
            {:else if excerpt === null}<span class="placeholder">Preview unavailable</span>
            {:else if excerpt}<span class="placeholder">No text to preview</span>
            {:else}<span class="preview-skeleton"><i></i><i></i><i></i></span>{/if}
          </span>
          {/if}
        </button>
      {/each}
    </div>
  {:else}
    <div class="empty"><Folder size={25} aria-hidden="true" /><strong>This folder is empty</strong><span>Files and folders will appear here.</span></div>
  {/if}
</section>

<style>
  .gallery { max-width: 1440px; margin-inline: auto; padding: calc(var(--workspace-top-edge, 0px) + 8px) clamp(16px, 4cqw, 56px) 36px; }
  .card-label strong, .folder-heading strong, .folder-note-title { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
  .card-label :global(svg), .folder-heading > :global(svg), .folder-entry :global(svg) { flex: none; color: var(--faint); }
  .gallery-grid { position: relative; }
  .gallery-card { position: absolute; width: var(--gallery-card-width); display: flex; flex-direction: column; min-width: 0; padding: 15px 16px; gap: 10px; text-align: start; border: 1px solid var(--line); border-radius: 16px; overflow: hidden; background: var(--raised); box-shadow: 0 2px 5px #0001; }
  .gallery-card:hover { border-color: var(--ring); box-shadow: 0 4px 10px #0002; }
  .gallery-card.marked { border-color: var(--teal); box-shadow: inset 0 0 0 1px var(--teal), 0 2px 5px #0001; }
  .card-label { display: flex; align-items: center; min-width: 0; gap: 7px; color: var(--ink); }
  .card-label strong { flex: 1; font-size: 15px; font-weight: 650; line-height: 1.3; }
  .search-gallery .card-label strong { white-space: normal; overflow-wrap: anywhere; }
  .card-matches { display: grid; gap: 2px; padding: 4px; border-radius: 9px; background: var(--raised); color: var(--ink); font-size: 12px; line-height: 1.45; }
  .card-match { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 4px 6px; border-radius: 6px; }
  .card-match:hover { background: var(--teal-wash); }
  .card-match > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .card-match samp, .card-more { flex: none; color: var(--faint); font: 10px var(--font); }
  .card-more { padding: 2px 6px 4px; }
  .attachment-card { padding: 0; gap: 0; }
  .attachment-label { padding: 9px 13px 10px; }
  .attachment-label strong { font-size: 13px; }
  .source-format { flex: none; color: var(--faint); font-size: 10px; }
  .source-preview { display: block; }
  .folder-card, .source-card { gap: 8px; padding: 12px 8px 8px; }
  .source-card .card-label { padding-inline: 7px; }
  .folder-heading { display: flex; align-items: center; gap: 10px; min-width: 0; padding-inline: 7px; }
  .folder-icon { display: grid; place-items: center; flex: none; inline-size: 36px; block-size: 36px; color: var(--muted); }
  .folder-heading-text { display: grid; flex: 1; min-width: 0; gap: 3px; }
  .folder-heading strong { color: var(--ink); font-size: 15px; font-weight: 650; line-height: 1.3; }
  .folder-meta { color: var(--muted); font-size: 11px; }
  .folder-preview, .note-preview { min-width: 0; overflow: hidden; color: var(--muted); }
  /* Folder contents filed front to back. They rest bunched together, then tip down and spread on hover or keyboard focus.
     The preview reserves the spread height, so the grid never moves. */
  .folder-preview { position: relative; display: block; isolation: isolate; container-type: inline-size; aspect-ratio: 100 / calc(31 + 7 * var(--slots)); border-radius: 10px; background: var(--raised); }
  .folder-scene {
    --folder-tone: color-mix(in srgb, var(--accent) 16%, var(--raised)); --folder-edge: color-mix(in srgb, var(--accent) 34%, var(--raised));
    position: absolute; left: 10cqw; bottom: 3cqw; width: 80cqw; height: 34cqw;
    transform-style: preserve-3d; transform-origin: bottom; transform: translateY(calc(-2cqw * (var(--slots) - 1))) perspective(600cqw) rotateX(-12deg);
  }
  .folder-scene > * { position: absolute; }
  .folder-card:is(:hover, :focus-visible) .folder-scene { transform: translateY(0) perspective(320cqw) rotateX(-28deg); }
  /* Undo the perspective's crowding, so every item rises the same 8cqw: 150 and .883 are 320 sin 28deg and cos 28deg. */
  .folder-card:is(:hover, :focus-visible) .folder-entry { --rise: calc(8 * var(--slot)); transform: translateZ(calc(-320cqw * var(--rise) / (150 - .883 * var(--rise)))); }
  .folder-card:is(:hover, :focus-visible) .nested-item { transform: none; }
  /* Longer names behind would otherwise show stray letters beside the front tab. */
  .folder-card:not(:hover, :focus-visible) .folder-entry + .folder-entry .folder-note-title { color: transparent; }
  @media (prefers-reduced-motion: no-preference) {
    .folder-scene, .folder-entry, .nested-item { transition: transform 260ms var(--ease-out); }
    .folder-note-title { transition: color 160ms; }
  }
  .folder-entry { inset: 0; border: 1px solid var(--line); border-radius: 5px; background: var(--raised); box-shadow: 0 -1px 5px #0003; transform: translateZ(calc(-14cqw * var(--slot))); }
  .folder-entry { display: flex; flex-direction: column; min-width: 0; overflow: hidden; }
  .folder-note-title { display: block; flex: none; padding: 4px 6px; border-bottom: 1px solid var(--line); color: var(--ink); font: 650 10px/13px var(--font); }
  /* Subfolders are tabbed file folders, labelled on the tab. */
  .folder-entry.subfolder-entry { border: 0; border-radius: 0; background: none; box-shadow: none; overflow: visible; }
  .subfolder-top { display: flex; align-items: flex-end; flex: none; min-width: 0; margin-bottom: -1px; padding-inline-end: 8px; }
  .nested-item { transform: translateY(110%); position: relative; flex: 0 1 34%; min-width: 0; height: 17px; margin-inline-start: 4px; padding: 2px 4px 0; overflow: hidden; border: 1px solid var(--line); border-bottom: 0; border-radius: 3px 3px 0 0; background: var(--raised); box-shadow: -1px 0 3px #0003; color: var(--muted); font: 5px/6px var(--font); overflow-wrap: anywhere; }
  .nested-item + .nested-item { margin-inline-start: -10%; }
  .nested-item:nth-of-type(3) { height: 19px; }
  .nested-item:nth-of-type(4) { height: 21px; }
  .nested-item.media { padding: 0; }
  .nested-item .mini-line { margin-bottom: 0; }
  .nested-item.nested-folder { border-color: var(--folder-edge); border-radius: 3px 5px 0 0; background: var(--folder-tone); }
  .subfolder-entry .folder-note-title { position: relative; flex: none; max-width: 70%; min-width: 45%; z-index: 1; border: 1px solid var(--folder-edge); border-bottom: 0; border-radius: 5px 8px 0 0; background: var(--folder-tone); }
  .subfolder-face { position: relative; flex: 1; border: 1px solid var(--folder-edge); border-radius: 0 5px 5px; background: var(--folder-tone); box-shadow: 0 -1px 5px #0003; }
  /* Narrow stacks rise less, so keep names clear of the item in front. */
  @container (max-width: 215px) { .folder-entry .folder-note-title { padding-block: 1px 3px; } }
  .caption-below .folder-note-title { border-bottom: 0; border-top: 1px solid var(--line); }
  .folder-entry-body { display: block; flex: 1; min-height: 0; overflow: hidden; padding: 4px 6px; font-size: 9px; line-height: 1.4; overflow-wrap: anywhere; }
  .folder-entry-body.media { padding: 0; }
  .mini-image, .mini-image img { display: block; width: 100%; height: 100%; }
  .wb-image-appearance { --wb-image-surface: var(--raised); }
  .mini-image img { object-fit: cover; object-position: left top; }
  .mini-source { display: block; font-family: var(--mono); white-space: pre; }
  .mini-line { display: block; margin-bottom: 2px; }
  .mini-callout { margin-bottom: 0; padding: 1px 4px; background: color-mix(in srgb, var(--wb-callout-color) 10%, transparent); }
  .mini-callout-head { border-start-start-radius: 4px; border-start-end-radius: 4px; color: var(--wb-callout-color); font-weight: 650; }
  .mini-callout-end { margin-bottom: 2px; border-end-start-radius: 4px; border-end-end-radius: 4px; }
  .mini-heading { color: var(--ink); font-weight: 650; }
  .mini-placeholder { display: grid; place-items: center; height: 100%; }
  .placeholder { color: var(--faint); font-size: 11px; }
  .note-preview { display: block; font-size: 13px; line-height: 1.45; }
  .note-preview:global([data-preview-fade]) {
    -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent);
    mask-image: linear-gradient(to bottom, #000 calc(100% - 24px), transparent);
  }
  .note-preview-content { display: flow-root; overflow-wrap: anywhere; }
  .note-preview-content > span, .gallery-callout > :global(span) { display: block; }
  .note-preview-content .gallery-task {
    /* Match the 20px Live Preview widget on its default 24.75px line. */
    --task-box-size: .808lh;
    position: relative; min-height: 1lh; padding-inline-start: calc(var(--gallery-quote-padding, 0px) + var(--task-box-size) + 4px);
  }
  .gallery-task > :global(.wb-task-box) {
    position: absolute; inset-block-start: calc((1lh - var(--task-box-size)) / 2); inset-inline-start: var(--gallery-quote-padding, 0px);
  }
  .note-preview-content > span + span { margin-block-start: var(--gallery-block-gap, 4px); }
  /* Slices of one callout touch, so their spacing is padding inside the tint. */
  .note-preview-content > .gallery-callout { --wb-callout-inset: 10px; --wb-callout-step: 8px; padding-block-start: var(--gallery-block-gap, 3px); }
  .note-preview-content > .gallery-callout:not(.callout-start) { margin-block-start: 0; }
  .note-preview-content > .gallery-callout:global(.wb-callout-head) { padding-block: 6px 2px; }
  .note-preview-content > .gallery-callout.gap-after { padding-block-end: 9px; }
  .note-preview-content > .gallery-callout:global(.wb-callout-end) { padding-block-end: 7px; }
  .callout-glyph :global(svg) { width: 14px; height: 14px; }
  .callout-fold { margin-inline-start: 4px; }
  .callout-fold :global(svg) { vertical-align: middle; }
  .callout-fold.closed :global(svg) { transform: rotate(-90deg); }
  .callout-fold.closed:dir(rtl) :global(svg) { transform: rotate(90deg); }
  .gallery-callout .gallery-code { background: var(--inset); }
  .note-preview .heading { color: var(--ink); font-weight: 650; }
  .gallery-image { display: block; width: 100%; height: auto; max-height: 160px; object-fit: contain; object-position: left center; border-radius: 4px; }
  .note-preview-content .gallery-table { display: table; width: 100%; table-layout: fixed; border-collapse: collapse; font-size: 11px; }
  .gallery-row { display: table-row; }
  .gallery-cell { display: table-cell; padding: 3px 4px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; border-block-end: 1px solid var(--line); }
  .table-heading { color: var(--ink); font-weight: 650; }
  .gallery-html { overflow: hidden; }
  .gallery-html :global(:is(h1, h2, h3, h4, h5, h6)) { margin: .35em 0; color: var(--ink); font-size: inherit; font-weight: 650; }
  .gallery-html > :global(:first-child) { margin-block-start: 0; }
  .gallery-html > :global(:last-child) { margin-block-end: 0; }
  .gallery-html :global(table) { font-size: 11px; }
  .gallery-math :global(.wb-math-display) { display: block; overflow: hidden; padding-inline: 0; }
  .gallery-math :global(.katex-display) { margin: 4px 0; }
  .gallery-code { overflow: hidden; padding: 5px 8px; border-radius: 6px; background: var(--raised); color: var(--ink); }
  .gallery-code code { display: block; font: 11px/1.45 var(--mono); white-space: pre; }
  /* Plain text is often prose, so wrap long lines instead of cutting them off. */
  .gallery-code .plain-preview { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 11; line-clamp: 11; overflow: hidden; white-space: pre-wrap; overflow-wrap: anywhere; }
  .quote { --gallery-quote-padding: 6px; border-inline-start: 2px solid var(--teal); padding-inline-start: var(--gallery-quote-padding); }
  .preview-skeleton i { display: block; width: 75%; height: 3px; margin-block: 9px; border-radius: 2px; background: var(--line); }
  .preview-skeleton i:last-child { width: 48%; }
  .empty { display: grid; justify-items: center; gap: 8px; padding: 56px 10px; border: 1px dashed var(--line); border-radius: 16px; color: var(--muted); text-align: center; }
  .empty strong { color: var(--ink); }
</style>
