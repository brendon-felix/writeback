import { Facet } from '@codemirror/state';
import { WidgetType } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { setWebLink, webLink } from './html-preview';
import { sanitizedSvg } from './svg-preview';
import { darkBoard, isBoard } from './board-picture';
import { trackImageBackground } from './image-appearance';
import { attachmentLink, ignoreAttachmentWidgetEvent } from './attachment-link';

export type VaultImageLoader = (path: string, wiki: boolean) => Promise<ArrayBuffer>;

export const loadVaultImage = Facet.define<VaultImageLoader, VaultImageLoader | undefined>({
  combine: values => values[0],
});

const mimeTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif',
};

export function imageSpec(rawPath: string, rawLabel: string, wiki = false) {
  // Accept a size by itself or after alt text, e.g. |300 or |Site plan|640x480.
  const pipe = rawLabel.lastIndexOf('|');
  const size = /^([1-9]\d{0,3})(?:x([1-9]\d{0,3}))?$/i.exec(rawLabel.slice(pipe + 1).trim());
  const label = (size ? (pipe < 0 ? '' : rawLabel.slice(0, pipe)) : rawLabel).trim();
  const source = rawPath.trim();
  const invert = source.endsWith('#invert');
  const path = (wiki ? source.split('#', 1)[0] : invert ? source.slice(0, -7) : source).trim();
  const remote = !wiki && webLink(source);
  if (remote) return { label: label || 'Open image', remote };
  if (!path || /^(?:[a-z][a-z\d+.-]*:|\/\/|\\)/i.test(path)) return;
  let decoded = path;
  try { if (!wiki) decoded = decodeURIComponent(path); } catch { return; }
  const extension = /\.([a-z]+)$/i.exec(decoded)?.[1].toLowerCase() ?? '';
  if (!Object.hasOwn(mimeTypes, extension)) return;
  const mime = mimeTypes[extension];
  return {
    label: label || decoded.split('/').at(-1) || 'Image', path: decoded, mime, wiki, invert,
    width: size ? Math.min(Number(size[1]), 1920) : undefined,
    height: size?.[2] ? Math.min(Number(size[2]), 1440) : undefined,
  };
}

export type LocalImage = { label: string; path: string; mime: string; wiki: boolean; invert: boolean; width?: number; height?: number };
type Pending = { spec: LocalImage; url?: string; cancelled: boolean; appearance?: ReturnType<typeof trackImageBackground>; unwatch?: () => void };
const linkedImages = new WeakMap<HTMLElement, Pending>();
/** Both versions of a picture that follows the theme, for saving inside a whiteboard. */
export const themedPictures = new WeakMap<HTMLImageElement, { light: HTMLImageElement; dark: HTMLImageElement }>();

export async function svgPicture(doc: Document, svg: string) {
  const img = doc.createElement('img'), url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
  img.src = url;
  try { await img.decode(); return img; } finally { URL.revokeObjectURL(url); }
}

/** Show a whiteboard in the app's colours, and follow the theme when it changes. */
async function showBoard(img: HTMLImageElement, svg: string, pending: Pending) {
  const doc = img.ownerDocument, theme = doc.defaultView?.matchMedia?.('(prefers-color-scheme: dark)');
  const darkened = darkBoard(svg);
  const show = () => {
    if (pending.url) URL.revokeObjectURL(pending.url);
    img.src = pending.url = URL.createObjectURL(new Blob([theme?.matches ? darkened : svg], { type: 'image/svg+xml' }));
  };
  try {
    const [light, dark] = await Promise.all([svgPicture(doc, svg), svgPicture(doc, darkened)]);
    themedPictures.set(img, { light, dark });
  } catch { /* Only the saved copy goes without. */ }
  if (pending.cancelled) return;
  theme?.addEventListener('change', show);
  pending.unwatch = () => theme?.removeEventListener('change', show);
  show();
}

function sizeImage(img: HTMLImageElement, { width, height }: { width?: number; height?: number }) {
  if (width) img.width = width; else img.removeAttribute('width');
  if (width && height) img.height = height; else img.removeAttribute('height');
  img.style.aspectRatio = width && height ? `${width} / ${height}` : '';
}

/** Give a picture that is already showing a new size without loading it again. */
export function resizeImage(root: HTMLElement, { width, height }: { width?: number; height?: number }): boolean {
  const span = root.querySelector<HTMLElement>('.wb-image'), img = span?.querySelector('img'), pending = span && linkedImages.get(span);
  if (!img || !pending || span.hasAttribute('aria-busy')) return false;
  Object.assign(pending.spec, { width, height });
  sizeImage(img, pending.spec);
  return true;
}

export class VaultImageWidget extends WidgetType {
  /** `file` is what the link resolves to, so the image loads again once a missing file appears. */
  constructor(readonly spec: LocalImage, readonly from: number, readonly file?: string) { super(); }
  eq(other: VaultImageWidget) {
    const { path, label, width, height, wiki, invert } = other.spec;
    return this.from === other.from && this.file === other.file && this.spec.path === path && this.spec.label === label
      && this.spec.width === width && this.spec.height === height && this.spec.wiki === wiki && this.spec.invert === invert;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const span = doc.createElement('span');
    span.className = 'wb-image wb-wiki-source wb-image-appearance';
    span.classList.toggle('wb-image-invert', this.spec.invert);
    const preview = doc.createElement('img');
    preview.alt = this.spec.label;
    preview.decoding = 'async';
    sizeImage(preview, this.spec);
    span.textContent = this.spec.label;
    span.setAttribute('aria-busy', 'true');
    span.addEventListener('dblclick', () => {
      view.dispatch({ selection: { anchor: this.from } });
      view.focus();
    });
    const board = isBoard(this.spec.path);
    // Boards bring their own dark colours, so their background needs no blending.
    const pending: Pending = { spec: this.spec, cancelled: false, appearance: board ? undefined : trackImageBackground(preview) };
    linkedImages.set(span, pending);
    const error = (reason: unknown) => {
      if (pending.cancelled) return;
      span.removeAttribute('aria-busy');
      span.classList.add('wb-image-missing', 'wb-wiki-unresolved');
      span.textContent = this.spec.label;
      span.title = `Could not preview image: ${String(reason)}`;
      view.requestMeasure();
    };
    preview.addEventListener('load', () => { span.removeAttribute('aria-busy'); view.requestMeasure(); });
    preview.addEventListener('error', () => error('This is not a readable image.'));
    const load = view.state.facet(loadVaultImage);
    void load?.(this.spec.path, this.spec.wiki).then(async bytes => {
      if (pending.cancelled) return;
      const contents = this.spec.mime === 'image/svg+xml' ? sanitizedSvg(bytes) : bytes;
      if (board) {
        await showBoard(preview, contents as string, pending);
        if (pending.cancelled) return;
      } else {
        pending.url = URL.createObjectURL(new Blob([contents], { type: this.spec.mime }));
        preview.src = pending.url;
      }
      attachmentLink(span, this.spec.path, this.spec.wiki, this.spec.label);
      span.replaceChildren(preview);
      view.requestMeasure();
    }).catch(error);
    return span;
  }
  ignoreEvent(event: Event) { return ignoreAttachmentWidgetEvent(event); }
  destroy(dom: HTMLElement) {
    const pending = linkedImages.get(dom);
    if (pending) {
      pending.cancelled = true;
      pending.appearance?.destroy();
      pending.unwatch?.();
      if (pending.url) URL.revokeObjectURL(pending.url);
    }
  }
}

export function externalImageLink(doc: Document, remote: string, label: string) {
  const link = doc.createElement('span');
  if (setWebLink(link, remote)) link.title = 'Open external image in your browser';
  link.textContent = label;
  return link;
}
