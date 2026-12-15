<script lang="ts">
  import { AudioLines, FileImage, FileSpreadsheet, FileText, Network, Video } from 'lucide-svelte';
  import TableExcerpt from './TableExcerpt.svelte';
  import { attachmentTab } from './attachment-tab';
  import { canvasPreview } from './canvas-preview';
  import { videoThumbnail } from './gallery-video';
  import { sanitizedSvg } from './svg-preview';

  let { path, modifiedMs, read, compact = false, generic = false }: { path: string; modifiedMs: number; read: (path: string) => Promise<ArrayBuffer>; compact?: boolean; generic?: boolean } = $props();
  const format = $derived(generic ? undefined : attachmentTab(path));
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

  function thumbnailLoaded(image: HTMLImageElement) {
    if (image.naturalWidth && image.naturalHeight) {
      const ratio = image.naturalWidth / image.naturalHeight;
      // Fit standard portrait pages at any column width, but crop unusually tall pages from the top.
      thumbnailRatio = format?.kind === 'pdf' ? Math.max(2 / 3, ratio) : ratio;
    }
    ready = true;
  }

  function observe(node: HTMLElement) {
    if (typeof IntersectionObserver === 'undefined') { visible = true; return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { visible = true; observer.disconnect(); }
    }, { root: node.closest('[data-gallery-scroll]'), rootMargin: '80px 0px' });
    observer.observe(node);
    return { destroy: () => observer.disconnect() };
  }

  $effect(() => {
    const file = path, spec = format;
    // Reload on catalog refresh when the file has changed.
    void modifiedMs;
    url = '';
    diagram = undefined;
    table = undefined;
    thumbnailRatio = undefined;
    failed = ready = false;
    // An audio tile is a static preview; opening it loads the player.
    if (!visible || !spec || spec.kind === 'audio') return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let objectUrl: string | undefined;
    void read(file).then(async bytes => {
      if (signal.aborted) return;
      if (spec.kind === 'canvas') {
        diagram = canvasPreview(document, bytes);
        ready = true;
        return;
      }
      if (spec.kind === 'workbook') {
        const { readWorkbook } = await import('./xlsx-table');
        if (signal.aborted) return;
        const book = readWorkbook(bytes);
        table = { rows: book.grid(0, 6, 5).rows, label: book.sheets[0].name };
        ready = true;
        return;
      }
      let blob: Blob;
      if (spec.kind === 'pdf') {
        const { pdfThumbnail } = await import('./pdf-preview');
        blob = await pdfThumbnail(document, bytes, signal);
      } else if (spec.kind === 'video') {
        blob = await videoThumbnail(document, bytes, spec.mime, signal);
      } else {
        blob = new Blob([spec.mime === 'image/svg+xml' ? sanitizedSvg(bytes) : bytes], { type: spec.mime });
      }
      if (!signal.aborted) url = objectUrl = URL.createObjectURL(blob);
    }).catch(() => { if (!signal.aborted) { ready = false; failed = true; } });
    return () => {
      lifetime.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  });

  $effect(() => { if (diagram && diagramHost) diagramHost.replaceChildren(diagram); });
</script>

<span class="attachment-preview" class:compact class:intrinsic={thumbnailRatio !== undefined} style:--thumbnail-ratio={thumbnailRatio}
  data-attachment-kind={format?.kind} aria-hidden="true" use:observe>
  {#if !ready}
    <span class="attachment-placeholder"><Icon size={compact ? 17 : 27} strokeWidth={1.5} /><span>{format ? labels[format.kind] : 'File'}</span></span>
  {/if}
  {#if !failed && url}
    {#key url}
      <img class:ready src={url} alt="" decoding="async" draggable="false"
        onload={event => thumbnailLoaded(event.currentTarget as HTMLImageElement)} onerror={() => { ready = false; failed = true; }} />
    {/key}
  {:else if diagram}
    <span class="canvas" bind:this={diagramHost}></span>
  {:else if table}
    <span class="workbook-preview"><TableExcerpt rows={table.rows} label={table.label} /></span>
  {/if}
</span>

<style>
  .attachment-preview { position: relative; display: grid; place-items: center; inline-size: 100%; aspect-ratio: var(--thumbnail-ratio, 2 / 1); min-height: 104px; max-height: 190px; overflow: hidden; background: var(--inset); color: var(--muted); }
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
