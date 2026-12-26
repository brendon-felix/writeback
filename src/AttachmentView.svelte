<script lang="ts">
  import { tick } from 'svelte';
  import { ChevronLeft, ChevronRight, Minus, Pencil, Plus } from 'lucide-svelte';
  import { attachmentTab } from './attachment-tab';
  import { baseName } from './vault-tree';
  import { desktop } from './native';
  import { attachmentKey, attachmentPreviews, readFileOnce } from './preview-cache';
  import { darkBoard, isBoard } from './board';
  import { darkMode } from './theme.svelte';
  import { sanitizedSvg } from './svg-preview';
  import { canvasPreview } from './canvas-preview';
  import type { PDFDocumentLoadingTask } from 'pdfjs-dist/types/src/display/api';
  import type { PDFViewer } from 'pdfjs-dist/types/web/pdf_viewer';

  let { root, path, modifiedMs, page, generic = false, onrename, onopen }: {
    root: string; path: string; modifiedMs: number; page?: number; generic?: boolean; onrename: () => void; onopen: () => void;
  } = $props();
  let pane: HTMLDivElement;
  let toolsHeight = $state(38);
  let pdfScroll = $state<HTMLDivElement>();
  let pdfPages = $state<HTMLDivElement>();
  let canvasHost = $state<HTMLDivElement>();
  let image = $state<HTMLImageElement>();
  let fitWidth = $state(0);
  let spec = $derived(generic ? undefined : attachmentTab(path));
  let loading = $state(true);
  let problem = $state('');
  let url = $state('');
  let numPages = $state(0);
  let current = $state(1);
  let requested = $state('1');
  let magnification = $state<number | null>(null);
  let pdfViewer = $state.raw<PDFViewer>();

  $effect(() => {
    const source = path, vault = root, format = spec;
    const revision = modifiedMs; // Reload if an external editor replaced the attachment.
    const dark = isBoard(source) && darkMode.current;
    if (!format) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    let objectURL = '';
    let task: PDFDocumentLoadingTask | undefined;
    let viewer: PDFViewer | undefined;
    loading = true;
    problem = '';
    url = '';
    numPages = 0;
    magnification = null;
    // The gallery may already hold this image, ready to paint.
    const known = format.kind === 'image' ? attachmentPreviews.acquire(attachmentKey(source, revision, dark)) : undefined;
    if (known?.value.url) {
      url = known.value.url;
      loading = false;
      return () => attachmentPreviews.release(known);
    }
    void readFileOnce(vault, source, revision, () => desktop.readAttachment(vault, source)).then(async bytes => {
      if (signal.aborted) return;
      if (format.kind === 'pdf') {
        // The viewer uses the matching PDF.js API installed on globalThis by this import.
        const api = await import('pdfjs-dist/legacy/build/pdf.mjs');
        const [{ PDFViewer, EventBus }, { default: worker }] = await Promise.all([
          import('pdfjs-dist/legacy/web/pdf_viewer.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.mjs?url'),
          import('pdfjs-dist/legacy/web/pdf_viewer.css'),
        ]);
        if (signal.aborted || !pdfScroll || !pdfPages) return;
        api.GlobalWorkerOptions.workerSrc = worker;
        const eventBus = new EventBus();
        const config = { container: pdfScroll, viewer: pdfPages, eventBus, abortSignal: signal,
          annotationMode: api.AnnotationMode.DISABLE, enableAutoLinking: false, maxCanvasPixels: 16_000_000 };
        viewer = new PDFViewer(config);
        const instance = viewer;
        eventBus.on('pagesinit', () => {
          if (signal.aborted) return;
          instance.currentScaleValue = 'page-width';
          numPages = instance.pagesCount;
          pdfViewer = instance;
          loading = false;
        }, { signal });
        eventBus.on('pagechanging', ({ pageNumber }: { pageNumber: number }) => {
          current = pageNumber;
          requested = String(pageNumber);
        }, { signal });
        eventBus.on('scalechanging', ({ scale }: { scale: number }) => { magnification = scale; }, { signal });
        eventBus.on('pagerendered', ({ error }: { error?: Error }) => { if (error) problem = 'Could not render a PDF page.'; }, { signal });
        task = api.getDocument({ data: new Uint8Array(bytes), enableXfa: false, useWasm: false, useWorkerFetch: false, useSystemFonts: true, maxImageSize: 16_000_000 });
        task.onPassword = () => { problem = 'This PDF is password-protected.'; loading = false; void task?.destroy().catch(() => {}); };
        const pdf = await task.promise;
        if (!signal.aborted) instance.setDocument(pdf);
      } else if (format.kind === 'canvas') {
        if (canvasHost) canvasHost.replaceChildren(canvasPreview(canvasHost.ownerDocument, bytes));
        loading = false;
      } else {
        const contents = format.mime !== 'image/svg+xml' ? bytes : dark ? darkBoard(sanitizedSvg(bytes)) : sanitizedSvg(bytes);
        objectURL = URL.createObjectURL(new Blob([contents], { type: format.mime }));
        url = objectURL;
        loading = false;
      }
    }).catch(reason => {
      if (!signal.aborted) { problem ||= String(reason instanceof Error ? reason.message : reason); loading = false; }
    });
    return () => {
      pdfViewer = undefined;
      viewer?.setDocument(null);
      lifetime.abort();
      void task?.destroy().catch(() => {});
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  });

  $effect(() => {
    const initial = page;
    const viewer = pdfViewer;
    if (viewer && initial) scrollToPage(viewer, initial);
  });

  function scrollToPage(viewer: PDFViewer, page: number) {
    const number = Math.min(viewer.pagesCount, Math.max(1, page));
    viewer.currentPageNumber = number;
    // PDF.js assigns scrollTop directly, so CSS scroll-padding is not applied.
    const target = viewer.getPageView(number - 1)?.div;
    if (pdfScroll && target) {
      const top = pdfScroll.getBoundingClientRect().top + parseFloat(getComputedStyle(pdfScroll).paddingTop);
      pdfScroll.scrollTop -= Math.max(0, top - target.getBoundingClientRect().top);
    }
  }

  export function goToPage(number: number) {
    if (pdfViewer && Number.isInteger(number)) scrollToPage(pdfViewer, number);
    requested = String(current);
  }
  function zoom(step: number) {
    if (pdfViewer) pdfViewer.updateScale({ steps: step });
    else if (image) {
      if (magnification === null) fitWidth = image.getBoundingClientRect().width;
      magnification = Math.max(.25, Math.min(4, (magnification ?? 1) * (step > 0 ? 1.25 : .8)));
    }
  }
  function fit() {
    if (pdfViewer) pdfViewer.currentScaleValue = 'page-width';
    else magnification = null;
  }

  export async function focus() {
    await tick();
    pane?.focus({ preventScroll: true });
  }
</script>

<section class="attachment-pane" aria-label={`${baseName(path)} preview`} style:--attachment-tools-height={`${toolsHeight}px`}>
  <div class="attachment-tools" role="group" aria-label="Attachment controls" bind:clientHeight={toolsHeight}>
    {#if spec?.kind === 'pdf'}
      <button title="Previous page" aria-label="Previous page" disabled={current <= 1 || !numPages} onclick={() => goToPage(current - 1)}><ChevronLeft size={16} /></button>
      <form class="attachment-page" onsubmit={(event) => { event.preventDefault(); goToPage(Number(requested)); }}>
        <input aria-label="PDF page" bind:value={requested} disabled={!numPages} inputmode="numeric" size="3" /> <span>/ {numPages || '–'}</span>
      </form>
      <button title="Next page" aria-label="Next page" disabled={current >= numPages} onclick={() => goToPage(current + 1)}><ChevronRight size={16} /></button>
    {/if}
    {#if spec?.kind === 'pdf' || spec?.kind === 'image'}
      <button title="Zoom out" aria-label="Zoom out" disabled={loading || !!problem} onclick={() => zoom(-1)}><Minus size={16} /></button>
      <button class="attachment-fit" title={spec.kind === 'pdf' ? 'Fit page width' : 'Fit image'} aria-label={spec.kind === 'pdf' ? 'Fit page width' : 'Fit image'} disabled={loading || !!problem} onclick={fit}>{magnification === null ? 'Fit' : `${Math.round(magnification * 100)}%`}</button>
      <button title="Zoom in" aria-label="Zoom in" disabled={loading || !!problem} onclick={() => zoom(1)}><Plus size={16} /></button>
    {/if}
    <button class="attachment-rename" title={generic ? 'Rename file' : 'Rename attachment'} aria-label={generic ? 'Rename file' : 'Rename attachment'} onclick={onrename}><Pencil size={15} /></button>
  </div>
  <div class="attachment-stage" tabindex="-1" bind:this={pane}>
    {#if !spec}
      <div class="attachment-fallback"><p>No preview is available for this file.</p><button type="button" onclick={onopen}>Open in Default App</button></div>
    {:else if loading}<p role="status">Loading attachment…</p>{/if}
    {#if spec && problem}<p role="alert">{problem}</p>{/if}
    {#if spec?.kind === 'pdf'}
      <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users scroll the document surface) -->
      <div class="attachment-pdf-scroll" data-main-scroll role="region" aria-label="PDF pages" tabindex="0" bind:this={pdfScroll}><div class="pdfViewer" bind:this={pdfPages}></div></div>
    {:else if spec?.kind === 'image' && url}
      <div class="attachment-image-scroll" data-main-scroll class:fit={magnification === null}>
        <img bind:this={image} src={url} alt={baseName(path)} onerror={() => { problem = 'Could not display this image.'; }}
          style:width={magnification === null ? undefined : `${fitWidth * magnification}px`} />
      </div>
    {:else if spec?.kind === 'canvas'}
      <div class="attachment-media" data-main-scroll bind:this={canvasHost}></div>
    {:else if url && spec?.kind === 'audio'}
      <div class="attachment-media" data-main-scroll><audio src={url} controls preload="metadata" aria-label={baseName(path)} onerror={() => { problem = 'This audio format is not playable in this WebView.'; }}></audio></div>
    {:else if url && spec?.kind === 'video'}
      <!-- svelte-ignore a11y_media_has_caption (vault media is user-provided; no generated caption track) -->
      <div class="attachment-media" data-main-scroll><video src={url} controls preload="metadata" aria-label={baseName(path)} onerror={() => { problem = 'This video format is not playable in this WebView.'; }}></video></div>
    {/if}
  </div>
</section>

<style>
  .attachment-pane { position: absolute; inset: 0 0 10px; --attachment-content-top: calc(var(--workspace-top-edge) + var(--attachment-tools-height)); }
  .attachment-tools { position: absolute; z-index: 2; inset: var(--workspace-top-edge) 0 auto; display: flex; align-items: center; flex-wrap: wrap; justify-content: center; gap: 4px; padding: 5px 8px; color: var(--muted); font: 12px/1.4 system-ui, sans-serif; }
  .attachment-tools button { display: inline-grid; place-items: center; min-width: 28px; min-height: 28px; border-radius: 6px; }
  .attachment-tools button:enabled:hover { background: var(--teal-wash); color: var(--ink); cursor: pointer; }
  .attachment-tools .attachment-fit { min-width: 42px; }
  .attachment-tools .attachment-rename { margin-inline-start: 9px; }
  .attachment-page { display: flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; }
  .attachment-page input { width: 3.2em; text-align: center; padding: 3px 4px; color: var(--ink); background: var(--inset); border: 1px solid var(--line); border-radius: 5px; }
  .attachment-stage { position: absolute; inset: 0; }
  .attachment-stage > p { position: absolute; z-index: 1; inset: var(--attachment-content-top) auto auto 10px; margin: 8px; padding: 7px 10px; border-radius: 6px; background: var(--paper); color: var(--muted); width: fit-content; }
  .attachment-fallback { padding: calc(var(--attachment-content-top) + 32px) 12px 12px; text-align: center; color: var(--muted); }
  .attachment-fallback button { border: 1px solid var(--line); background: var(--rail-control); color: var(--ink); padding: 5px 12px; border-radius: 8px; }
  .attachment-fallback button:hover { background: var(--teal-wash); }
  .attachment-stage > p[role='alert'] { color: var(--danger); }
  .attachment-pdf-scroll, .attachment-image-scroll, .attachment-media { position: absolute; inset: 0; overflow: auto; overscroll-behavior: contain; scroll-padding-block-start: var(--attachment-content-top); }
  .attachment-pdf-scroll { padding: calc(var(--attachment-content-top) + 8px) 10px 0; --page-border: 1px solid var(--line); }
  .attachment-image-scroll, .attachment-media { padding: calc(var(--attachment-content-top) + 12px) 12px 12px; text-align: center; }
  .attachment-image-scroll img { display: block; margin-inline: auto; height: auto; }
  .attachment-image-scroll.fit { display: grid; grid-template: minmax(0, 1fr) / minmax(0, 1fr); place-items: center; }
  .attachment-image-scroll.fit img { max-width: 100%; max-height: 100%; object-fit: contain; min-height: 0; }
  .attachment-media :is(audio, video) { max-width: 100%; max-height: 100%; }
</style>
