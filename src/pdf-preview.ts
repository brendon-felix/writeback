import { AnnotationMode, getDocument, GlobalWorkerOptions } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { RenderTask } from 'pdfjs-dist/types/src/display/api';
import worker from 'pdfjs-dist/legacy/build/pdf.worker.mjs?url';

GlobalWorkerOptions.workerSrc = worker;

export async function pdfThumbnail(doc: Document, bytes: ArrayBuffer, signal: AbortSignal): Promise<Blob> {
  signal.throwIfAborted();
  const task = getDocument({ data: new Uint8Array(bytes), enableXfa: false, useWasm: false, useWorkerFetch: false, useSystemFonts: true, maxImageSize: 16_000_000 });
  let rendering: RenderTask | undefined;
  let destroying: Promise<void> | undefined;
  const destroy = () => destroying ??= task.destroy().catch(() => {});
  const abort = () => { rendering?.cancel(); void destroy(); };
  signal.addEventListener('abort', abort, { once: true });
  task.onPassword = abort;
  try {
    const pdf = await task.promise;
    signal.throwIfAborted();
    const page = await pdf.getPage(1);
    signal.throwIfAborted();
    const size = page.getViewport({ scale: 1 });
    if (!(size.width > 0 && size.height > 0)) throw new Error('Invalid PDF page size.');
    const viewport = page.getViewport({ scale: Math.min(480 / size.width, 640 / size.height) });
    const canvas = doc.createElement('canvas');
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    rendering = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
    await rendering.promise;
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Cannot create PDF thumbnail.'))));
  } finally {
    signal.removeEventListener('abort', abort);
    await destroy();
  }
}

export async function renderPdf(host: HTMLElement, bytes: ArrayBuffer, initial: number, height: number, signal: AbortSignal, measure: () => void) {
  const task = getDocument({ data: new Uint8Array(bytes), enableXfa: false, useWasm: false, useWorkerFetch: false, useSystemFonts: true, maxImageSize: 16_000_000 });
  let rendering: RenderTask | undefined;
  signal.addEventListener('abort', () => { rendering?.cancel(); void task.destroy().catch(() => {}); }, { once: true });
  let passwordRequired = false;
  task.onPassword = () => { passwordRequired = true; void task.destroy().catch(() => {}); };
  const pdf = await task.promise.catch(async error => {
    await task.destroy().catch(() => {});
    if (passwordRequired) throw new Error('Password-protected PDF previews are not supported.');
    throw error;
  });
  if (signal.aborted) return;
  const doc = host.ownerDocument;
  const nav = doc.createElement('div'), label = doc.createElement('span');
  nav.className = 'wb-pdf-tools';
  label.setAttribute('role', 'status');
  const prev = doc.createElement('button'), next = doc.createElement('button');
  prev.textContent = 'Previous page'; next.textContent = 'Next page';
  nav.append(prev, label, next);
  const scroll = doc.createElement('div');
  scroll.className = 'wb-pdf-scroll';
  scroll.style.maxHeight = `${height}px`;
  const canvas = doc.createElement('canvas');
  canvas.setAttribute('role', 'img');
  scroll.append(canvas);
  host.replaceChildren(nav, scroll);
  let pageNumber = Math.min(initial, pdf.numPages);
  async function show() {
    prev.disabled = next.disabled = true;
    try {
      const page = await pdf.getPage(pageNumber);
      if (signal.aborted) return;
      const size = page.getViewport({ scale: 1 });
      if (!(size.width > 0 && size.height > 0)) throw new Error('Invalid PDF page size.');
      const viewport = page.getViewport({ scale: Math.min(1400 / size.width, 1800 / size.height, 2) });
      canvas.width = Math.max(1, Math.ceil(viewport.width));
      canvas.height = Math.max(1, Math.ceil(viewport.height));
      rendering = page.render({ canvas, viewport, annotationMode: AnnotationMode.DISABLE });
      await rendering.promise;
      label.textContent = `${pageNumber} / ${pdf.numPages}`;
      canvas.setAttribute('aria-label', `PDF page ${pageNumber} of ${pdf.numPages}`);
      scroll.scrollTop = 0;
    } catch (e) {
      if (!signal.aborted) { label.textContent = 'Cannot display this page.'; canvas.width = 0; canvas.height = 0; }
    } finally {
      rendering = undefined;
      prev.disabled = pageNumber <= 1;
      next.disabled = pageNumber >= pdf.numPages;
      if (!signal.aborted) measure();
    }
  }
  prev.onclick = () => { if (!prev.disabled) { pageNumber--; void show(); } };
  next.onclick = () => { if (!next.disabled) { pageNumber++; void show(); } };
  await show();
}
