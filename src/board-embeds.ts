import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { xml, type EmbedPreview } from './board';

const paper = '#fffdfb';
const rasters = new WeakMap<Element, string>();

/** A small JPEG of a picture already on screen, so the saved SVG shows it without the linked file. */
function raster(element: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement, shown: number): string | undefined {
  const known = rasters.get(element);
  if (known) return known;
  const [width, height] = element instanceof HTMLImageElement ? [element.naturalWidth, element.naturalHeight]
    : element instanceof HTMLVideoElement ? [element.videoWidth, element.videoHeight] : [element.width, element.height];
  if (!width || !height || element instanceof HTMLVideoElement && element.readyState < 2) return;
  const scale = Math.min(1, shown * 1.5 / width, 900 / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return;
  try {
    context.fillStyle = paper;
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL('image/jpeg', .8);
    if (element instanceof HTMLImageElement) rasters.set(element, url);
    return url;
  } catch { return; } // Some engines refuse to read back certain pictures.
}

/** Redraw a rendered embed as plain SVG: note outlines, pictures and lines of text. */
export function capturePreview(node: HTMLElement): EmbedPreview | undefined {
  const box = node.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const parts: string[] = [];
  // Screen measurements include the board's zoom; the saved picture must not.
  const items = node.closest('.board-items');
  const zoom = items ? new DOMMatrix(getComputedStyle(items).transform).a || 1 : 1;
  const n = (value: number) => Math.round(value * 10) / 10;
  const d = (value: number) => n(value / zoom);
  const place = (rect: DOMRect) => `x="${d(rect.left - box.left)}" y="${d(rect.top - box.top)}" width="${d(rect.width)}" height="${d(rect.height)}"`;
  for (const card of node.querySelectorAll('.wb-note-embed')) {
    parts.push(`<rect ${place(card.getBoundingClientRect())} rx="7" fill="none" stroke="#d8cfca"/>`);
  }
  for (const picture of [...node.querySelectorAll<HTMLImageElement | HTMLCanvasElement | HTMLVideoElement>('img, canvas, video')].slice(0, 12)) {
    const rect = picture.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const url = raster(picture, rect.width / zoom);
    parts.push(url ? `<image ${place(rect)} href="${url}"/>` : `<rect ${place(rect)} rx="6" fill="#e9e2dc"/>`);
  }
  for (const diagram of node.querySelectorAll<SVGSVGElement>('.wb-canvas-diagram')) {
    const rect = diagram.getBoundingClientRect();
    const copy = diagram.cloneNode(true) as SVGSVGElement;
    copy.removeAttribute('class');
    for (const [name, value] of [['x', rect.left - box.left], ['y', rect.top - box.top], ['width', rect.width], ['height', rect.height]] as const) copy.setAttribute(name, String(d(value)));
    parts.push(new XMLSerializer().serializeToString(copy));
  }
  for (const cell of [...node.querySelectorAll('th, td')].slice(0, 400)) {
    parts.push(`<rect ${place(cell.getBoundingClientRect())} fill="none" stroke="#d8cfca"/>`);
  }
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let runs = 0;
  for (let text = walker.nextNode(); text && runs < 500; text = walker.nextNode()) {
    const parent = text.parentElement;
    if (!parent || !text.nodeValue?.trim() || parent.closest('button, svg, style, audio, video, .katex-mathml, .wb-code-fence')) continue;
    const style = getComputedStyle(parent);
    if (style.visibility === 'hidden' || style.opacity === '0' || /^(?:transparent|rgba\(.*, 0\))$/.test(style.color)) continue;
    const size = parseFloat(style.fontSize);
    const look = [`font-size="${n(size)}"`, Number(style.fontWeight) >= 600 && 'font-weight="700"', style.fontStyle === 'italic' && 'font-style="italic"',
      /mono|menlo|consolas/i.test(style.fontFamily.split(',').slice(0, 2).join()) && 'font-family="ui-monospace, Menlo, Consolas, monospace"'].filter(Boolean).join(' ');
    let line: { left: number; top: number; height: number; text: string } | undefined;
    const emit = () => {
      if (!line) return;
      parts.push(`<text xml:space="preserve" x="${d(line.left - box.left)}" y="${n((line.top - box.top + line.height / 2) / zoom + size * .35)}" ${look}>${xml(line.text)}</text>`);
      runs++;
    };
    // Follow the browser's own wrapping, a word at a time.
    for (const word of text.nodeValue.matchAll(/\s*\S+\s*/g)) {
      const start = word.index + word[0].search(/\S/);
      range.setStart(text, start);
      range.setEnd(text, start + 1);
      const rect = range.getClientRects()[0];
      if (!rect?.width) continue;
      if (line && Math.abs(line.top - rect.top) < 3 * zoom) line.text += word[0].slice(start - word.index);
      else { emit(); line = { left: rect.left, top: rect.top, height: rect.height, text: word[0].trimStart() }; }
    }
    emit();
  }
  return { width: Math.ceil(d(box.width)), height: Math.ceil(d(box.height)), svg: parts.join('') };
}

export type BoardEmbeds = {
  /** A read-only editor that renders one embed exactly as a note would. */
  state(source: string): EditorState;
  /** Changes whenever the embedded file is replaced, edited or found. */
  stamp(source: string): string;
  open(source: string): void;
};

type Embedded = { source: string; stamp: string };

export function embedHost(embeds: BoardEmbeds, captured: (source: string, preview: EmbedPreview) => void) {
  return (node: HTMLElement, initial: Embedded) => {
    let current = initial;
    let view: EditorView | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (node.querySelector('[aria-busy="true"]')) return;
        const preview = capturePreview(node);
        if (preview) captured(current.source, preview);
      }, 350);
    };
    const resized = new ResizeObserver(changed);
    const mutated = new MutationObserver(changed);
    resized.observe(node);
    mutated.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy', 'src'] });
    const load = () => {
      view?.destroy();
      view = new EditorView({ state: embeds.state(current.source), parent: node });
      changed();
    };
    load();
    return {
      update(next: Embedded) {
        if (next.source === current.source && next.stamp === current.stamp) return;
        current = next;
        load();
      },
      destroy() { clearTimeout(timer); resized.disconnect(); mutated.disconnect(); view?.destroy(); },
    };
  };
}
