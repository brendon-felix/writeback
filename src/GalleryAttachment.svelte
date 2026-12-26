<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { AudioLines, FileImage, FileSpreadsheet, FileText, Network, Video } from 'lucide-svelte';
  import TableExcerpt from './TableExcerpt.svelte';
  import { attachmentTab } from './attachment-tab';
  import { canvasPreview } from './canvas-preview';
  import { videoThumbnail } from './gallery-video';
  import { darkBoard, isBoard } from './board';
  import { darkMode } from './theme.svelte';
  import { sanitizedSvg } from './svg-preview';
  import { refreshQueue } from './refresh-queue';
  import { attachmentKey, attachmentPreviews, type AttachmentPreview, type Held } from './preview-cache';

  let { path, modifiedMs, read, compact = false, generic = false }: { path: string; modifiedMs: number; read: (path: string) => Promise<ArrayBuffer>; compact?: boolean; generic?: boolean } = $props();
  const format = $derived(generic ? undefined : attachmentTab(path));
  // Catalog refreshes replace the note object, so effects depend on these values instead.
  const file = $derived(path);
  const kind = $derived(format?.kind);
  const mime = $derived(format && 'mime' in format ? format.mime : '');
  const revision = $derived(modifiedMs);
  const dark = $derived(isBoard(path) && darkMode.current);
  const icons = { image: FileImage, pdf: FileText, canvas: Network, audio: AudioLines, video: Video, workbook: FileSpreadsheet };
  const labels = { image: 'Image', pdf: 'PDF document', canvas: 'Canvas', audio: 'Audio', video: 'Video', workbook: 'Excel workbook' };
  const Icon = $derived(format ? icons[format.kind] : FileText);
  let visible = $state(false);
  let url = $state('');
  let diagram = $state.raw<HTMLElement>();
  let table = $state.raw<{ rows: string[][]; label: string }>();
  let diagramHost = $state<HTMLSpanElement>();
  let ready = $state(false);
  let failed = $state(false);
  let thumbnailRatio = $state<number>();

  function loadImage(src: string) {
    return new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('This image could not be displayed.'));
      image.src = src;
    });
  }

  function observe(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') { visible = true; return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { visible = true; observer.disconnect(); }
    }, { root: node.closest('[data-gallery-scroll]'), rootMargin: '80px 0px' });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  let queue: ReturnType<typeof refreshQueue> | undefined;
  let held: Held<AttachmentPreview> | undefined;

  function show(next: Held<AttachmentPreview>) {
    held = next;
    const { value } = next;
    url = value.url ?? '';
    thumbnailRatio = value.ratio;
    table = value.table;
    // An element can only be in one place, and other cards may show this file too.
    diagram = value.diagram?.cloneNode(true) as HTMLElement | undefined;
    failed = false;
    ready = true;
  }

  $effect(() => {
    const source = file, type = kind, mimeType = mime;
    url = '';
    diagram = undefined;
    table = undefined;
    thumbnailRatio = undefined;
    failed = ready = false;
    // An audio tile is a static preview; opening it loads the player.
    if (!type || type === 'audio') return;
    const known = attachmentPreviews.acquire(attachmentKey(source, untrack(() => revision), untrack(() => dark)));
    if (known) show(known);
    const lifetime = new AbortController();
    const { signal } = lifetime;
    // Replace the preview only once its successor is ready to paint.
    async function load() {
      let nextUrl: string | undefined;
      const darkened = untrack(() => dark);
      const key = attachmentKey(source, untrack(() => revision), darkened);
      const publish = async (value: AttachmentPreview, size: number, dispose?: () => void) => {
        const previous = held;
        show(attachmentPreviews.put(key, value, size, dispose));
        await tick();
        attachmentPreviews.release(previous);
      };
      try {
        const bytes = await read(source);
        if (signal.aborted) return;
        if (type === 'canvas') {
          await publish({ diagram: canvasPreview(document, bytes) }, bytes.byteLength);
        } else if (type === 'workbook') {
          const { readWorkbook } = await import('./xlsx-table');
          if (signal.aborted) return;
          const book = readWorkbook(bytes);
          await publish({ table: { rows: book.grid(0, 6, 5).rows, label: book.sheets[0].name } }, 4096);
        } else {
          let blob: Blob;
          if (type === 'pdf') {
            const { pdfThumbnail } = await import('./pdf-preview');
            blob = await pdfThumbnail(document, bytes, signal);
          } else if (type === 'video') {
            blob = await videoThumbnail(document, bytes, mimeType, signal);
          } else {
            blob = new Blob([mimeType !== 'image/svg+xml' ? bytes : darkened ? darkBoard(sanitizedSvg(bytes)) : sanitizedSvg(bytes)], { type: mimeType });
          }
          if (signal.aborted) return;
          nextUrl = URL.createObjectURL(blob);
          const image = await loadImage(nextUrl);
          if (signal.aborted) return;
          let shape: number | undefined;
          if (image.naturalWidth && image.naturalHeight) {
            const ratio = image.naturalWidth / image.naturalHeight;
            // Fit standard portrait pages at any column width, but crop unusually tall pages from the top.
            shape = type === 'pdf' ? Math.max(2 / 3, ratio) : ratio;
          }
          const shared = nextUrl;
          nextUrl = undefined;
          await publish({ url: shared, ratio: shape }, blob.size, () => URL.revokeObjectURL(shared));
        }
      } catch {
        // A file can be unreadable while it is being written. Keep the last good preview.
        if (!signal.aborted && !untrack(() => ready)) failed = true;
      } finally {
        if (nextUrl) URL.revokeObjectURL(nextUrl);
      }
    }
    const loads = queue = refreshQueue(load);
    return () => {
      lifetime.abort();
      loads.stop();
      if (queue === loads) queue = undefined;
      attachmentPreviews.release(held);
      held = undefined;
    };
  });

  // Runs after the effect above, for the first load and whenever this file changes.
  $effect(() => {
    void [kind, mime];
    const key = attachmentKey(file, revision, dark);
    if (visible && held?.key !== key) queue?.request();
  });

  $effect(() => { if (diagram && diagramHost) diagramHost.replaceChildren(diagram); });
</script>

<span class="attachment-preview" class:compact class:intrinsic={thumbnailRatio !== undefined} style:--thumbnail-ratio={thumbnailRatio}
  data-attachment-kind={format?.kind} aria-hidden="true" use:observe>
  {#if !ready}
    <span class="attachment-placeholder"><Icon size={compact ? 17 : 27} strokeWidth={1.5} /><span>{format ? labels[format.kind] : 'File'}</span></span>
  {/if}
  {#if !failed && url}
    <img class:ready src={url} alt="" decoding={ready ? 'sync' : 'async'} draggable="false"
      onerror={() => { ready = false; failed = true; }} />
  {:else if diagram}
    <span class="canvas" bind:this={diagramHost}></span>
  {:else if table}
    <span class="workbook-preview"><TableExcerpt rows={table.rows} label={table.label} /></span>
  {/if}
</span>

<style>
  .attachment-preview { position: relative; display: grid; place-items: center; inline-size: 100%; aspect-ratio: var(--thumbnail-ratio, 2 / 1); min-height: 104px; max-height: 190px; overflow: hidden; background: var(--raised); color: var(--muted); }
  .attachment-preview.intrinsic { max-height: 320px; }
  .attachment-preview.intrinsic[data-attachment-kind='pdf'] { max-height: none; }
  .attachment-preview:has(.workbook-preview) { aspect-ratio: auto; max-height: none; }
  .attachment-preview.compact { aspect-ratio: auto; height: 100%; min-height: 0; max-height: none; }
  .compact .attachment-placeholder { gap: 3px; font-size: 9px; }
  .workbook-preview { display: block; min-width: 0; width: 100%; padding: 8px; }
  .attachment-placeholder { display: grid; justify-items: center; gap: 7px; color: var(--muted); font-size: 11px; }
  img, .canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  /* Don't override the retained Gallery frame's inherited visibility. */
  img { opacity: 0; object-fit: cover; }
  img.ready { opacity: 1; }
  [data-attachment-kind='image'] > img, [data-attachment-kind='pdf'] > img { object-position: left top; }
  .canvas { display: grid; place-items: center; padding: 10px; text-align: center; }
  .canvas :global(div) { width: 100%; height: 100%; align-content: center; }
  .canvas :global(svg) { display: block; width: 100%; height: 100%; }
</style>
