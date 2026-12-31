import type { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { xml, type EmbedPreview } from './board';
import { embedPicture, sizeEmbed, type TextLink } from './board-text';
import { invertPixels } from './image-appearance';
import { resizeImage, themedPictures } from './image-preview';

const rasters = new WeakMap<Element, { url: string; shown: number }>();

/** A small copy of a picture already on screen, so the saved SVG shows it without the linked file. */
function raster(element: HTMLImageElement | HTMLCanvasElement | HTMLVideoElement, shown: number, invert = false, longest = 900): string | undefined {
  const known = rasters.get(element);
  // A picture made larger since needs more detail.
  if (known && shown <= known.shown * 1.25) return known.url;
  const [width, height] = element instanceof HTMLImageElement ? [element.naturalWidth, element.naturalHeight]
    : element instanceof HTMLVideoElement ? [element.videoWidth, element.videoHeight] : [element.width, element.height];
  if (!width || !height || element instanceof HTMLVideoElement && element.readyState < 2) return;
  const scale = Math.min(1, shown * 1.5 / width, longest / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext('2d');
  if (!context) return;
  try {
    context.drawImage(element, 0, 0, canvas.width, canvas.height);
    const image = context.getImageData(0, 0, canvas.width, canvas.height), { data } = image;
    let clear = false;
    for (let i = 3; i < data.length && !clear; i += 4) clear = data[i] < 255;
    if (invert) { invertPixels(data); context.putImageData(image, 0, 0); }
    // Only PNG keeps transparency everywhere, but it is large for photos.
    const url = clear ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', .8);
    if (url.length > 1_500_000 && longest > 300) return raster(element, shown, invert, longest * .6);
    if (element instanceof HTMLImageElement) rasters.set(element, { url, shown });
    return url;
  } catch { return; } // Some engines refuse to read back certain pictures.
}

type Paint = { color: string; opacity: number };

/** A computed colour as hex and opacity, or nothing if it is invisible. */
function paintOf(value: string): Paint | undefined {
  const mixed = /^color\(srgb ([^)]*)\)$/.exec(value);
  const parts = (mixed?.[1] ?? /^rgba?\(([^)]*)\)$/.exec(value)?.[1])?.match(/[\d.]+(?:e-?\d+)?%?/g)?.map(part => parseFloat(part) / (part.endsWith('%') ? 100 : 1));
  if (!parts || parts.length < 3) return;
  const opacity = parts[3] ?? 1;
  if (!opacity) return;
  const color = `#${parts.slice(0, 3).map(part => Math.max(0, Math.min(255, Math.round(mixed ? part * 255 : part))).toString(16).padStart(2, '0')).join('')}`;
  return { color, opacity };
}
const filled = ({ color, opacity }: Paint, name = 'fill') => `${name}="${color}"${opacity < 1 ? ` ${name}-opacity="${Math.round(opacity * 1000) / 1000}"` : ''}`;

/** An equation as a white picture to use as a mask, since a saved SVG can't bring KaTeX's fonts along. The mask takes any colour. */
function mathPicture(math: Element, zoom: number): { left: number; top: number; width: number; height: number; url: string } | undefined {
  const drawing: { left: number; top: number; right: number; bottom: number; draw: (context: CanvasRenderingContext2D) => void }[] = [];
  const add = ({ left, top, right, bottom }: { left: number; top: number; right: number; bottom: number }, draw: (context: CanvasRenderingContext2D) => void) => {
    if (right > left && bottom > top) drawing.push({ left, top, right, bottom, draw });
  };
  const range = document.createRange();
  const walker = document.createTreeWalker(math, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text) {
      const parent = node.parentElement!, text = node.data;
      if (!text.replace(/[\s\u200b]/g, '') || parent.closest('svg')) continue;
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect(), style = getComputedStyle(parent);
      add(rect, context => {
        context.font = `${style.fontStyle} ${style.fontWeight} ${parseFloat(style.fontSize) * zoom}px ${style.fontFamily}`;
        context.fillText(text, rect.left, rect.top + context.measureText(text).fontBoundingBoxAscent);
      });
    } else if (node instanceof SVGPathElement) {
      const svg = node.ownerSVGElement!, rect = svg.getBoundingClientRect(), view = svg.viewBox.baseVal;
      if (!view.width || !view.height) continue;
      const fit = svg.getAttribute('preserveAspectRatio') ?? 'xMidYMid meet';
      let x = rect.width / view.width, y = rect.height / view.height;
      if (!fit.startsWith('none')) x = y = fit.endsWith('slice') ? Math.max(x, y) : Math.min(x, y);
      const spare = rect.width - view.width * x;
      const left = rect.left + (fit.startsWith('xMid') ? spare / 2 : fit.startsWith('xMax') ? spare : 0);
      const parent = svg.parentElement!, clip = getComputedStyle(parent).overflowX === 'visible' ? rect : parent.getBoundingClientRect();
      const shown = { left: Math.max(rect.left, clip.left), top: rect.top, right: Math.min(rect.right, clip.right), bottom: rect.bottom };
      const path = new Path2D(node.getAttribute('d') ?? '');
      add(shown, context => {
        context.beginPath();
        context.rect(shown.left, shown.top, shown.right - shown.left, shown.bottom - shown.top);
        context.clip();
        context.translate(left, rect.top);
        context.scale(x, y);
        context.translate(-view.x, -view.y);
        context.fill(path);
      });
    } else if (node instanceof HTMLElement) {
      // Fraction bars, rules and table lines are borders.
      const style = getComputedStyle(node), rect = node.getBoundingClientRect();
      const [top, right, bottom, left] = [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth].map(width => parseFloat(width) * zoom || 0);
      for (const edge of [
        top && { ...edges(rect), bottom: rect.top + top }, bottom && { ...edges(rect), top: rect.bottom - bottom },
        left && { ...edges(rect), right: rect.left + left }, right && { ...edges(rect), left: rect.right - right },
      ]) if (edge) add(edge, context => context.fillRect(edge.left, edge.top, edge.right - edge.left, edge.bottom - edge.top));
    }
  }
  if (!drawing.length) return;
  const pad = 2 * zoom;
  const left = Math.min(...drawing.map(part => part.left)) - pad, top = Math.min(...drawing.map(part => part.top)) - pad;
  const width = Math.max(...drawing.map(part => part.right)) + pad - left, height = Math.max(...drawing.map(part => part.bottom)) + pad - top;
  const canvas = document.createElement('canvas');
  const scale = Math.min(3 / zoom, 4096 / width, 4096 / height);
  canvas.width = Math.ceil(width * scale);
  canvas.height = Math.ceil(height * scale);
  const context = canvas.getContext('2d');
  if (!context) return;
  context.scale(scale, scale);
  context.translate(-left, -top);
  context.fillStyle = '#fff';
  for (const { draw } of drawing) { context.save(); draw(context); context.restore(); }
  return { left, top, width, height, url: canvas.toDataURL('image/png') };
}
const edges = ({ left, top, right, bottom }: DOMRect) => ({ left, top, right, bottom });

/** What scrolls inside an embed that is held to a height. */
export const scrollers = ':is(.wb-note-embed, .wb-attachment, .wb-web-embed)';

/** Saved boards are always light, whatever the app shows, so measure in light colours. Nothing is painted in between. */
export function capturePreview(node: HTMLElement): EmbedPreview | undefined {
  node.classList.add('still', 'light-picture');
  // The saved picture shows the top of anything that scrolls.
  const scrolled = [...node.querySelectorAll<HTMLElement>(scrollers)].map(element => ({ element, top: element.scrollTop, left: element.scrollLeft }));
  for (const { element } of scrolled) element.scrollTop = element.scrollLeft = 0;
  // Nor is it turned, since the saved picture turns the whole item.
  const turned = node.closest<HTMLElement>('.board-text'), rotate = turned?.style.rotate;
  if (rotate) turned!.style.rotate = 'none';
  try { return drawPreview(node); }
  finally {
    if (rotate) turned!.style.rotate = rotate;
    for (const { element, top, left } of scrolled) { element.scrollTop = top; element.scrollLeft = left; }
    node.classList.remove('light-picture');
    void node.offsetWidth; // Settle on the app's colours before transitions come back.
    node.classList.remove('still');
  }
}

/** Redraw a rendered embed as plain SVG: backgrounds, icons, equations, pictures and lines of text. */
function drawPreview(node: HTMLElement): EmbedPreview | undefined {
  const box = node.getBoundingClientRect();
  if (!box.width || !box.height) return;
  const parts: string[] = [];
  // Screen measurements include the board's zoom; the saved picture must not.
  const items = node.closest('.board-items');
  const zoom = items ? new DOMMatrix(getComputedStyle(items).transform).a || 1 : 1;
  const n = (value: number) => Math.round(value * 10) / 10;
  const d = (value: number) => n(value / zoom);
  const place = (rect: DOMRect) => `x="${d(rect.left - box.left)}" y="${d(rect.top - box.top)}" width="${d(rect.width)}" height="${d(rect.height)}"`;
  const base = paintOf(getComputedStyle(node).color)?.color;
  // The text's own colour is left out, so the saved text takes the colour of its item.
  const ink = (color: string) => { const paint = paintOf(color); return paint && paint.color !== base ? ` ${filled(paint)}` : ''; };
  const block = (rect: { left: number; top: number; width: number; height: number }, paint: Paint, radii: number[]) => {
    const x = d(rect.left - box.left), y = d(rect.top - box.top), w = d(rect.width), h = d(rect.height);
    const [a, b, c, e] = radii.map(radius => Math.min(n(radius) || 0, w / 2, h / 2));
    parts.push(`<path d="M${x + a} ${y}h${n(w - a - b)}q${b} 0 ${b} ${b}v${n(h - b - c)}q0 ${c} ${-c} ${c}h${n(c + e - w)}q${-e} 0 ${-e} ${-e}v${n(e + a - h)}q0 ${-a} ${a} ${-a}z" ${filled(paint)}/>`);
  };
  for (const element of [...node.querySelectorAll<HTMLElement>('.cm-editor *')].slice(0, 4000)) {
    if (!(element instanceof HTMLElement) || element.closest('.katex, .wb-code-copy, .wb-attachment, .wb-image')) continue;
    const style = getComputedStyle(element), rect = element.getBoundingClientRect();
    if (!rect.width || !rect.height || style.visibility === 'hidden' || style.opacity === '0') continue;
    const corners = (from: CSSStyleDeclaration) => [from.borderTopLeftRadius, from.borderTopRightRadius, from.borderBottomRightRadius, from.borderBottomLeftRadius].map(parseFloat);
    const background = paintOf(style.backgroundColor);
    if (background) block(rect, background, corners(style));
    if (element.matches('.wb-code-line, .wb-task-box, .wb-list-bullet')) {
      // These are painted by a pseudo-element, which can't be measured directly.
      const before = getComputedStyle(element, '::before'), paint = paintOf(before.backgroundColor);
      const width = parseFloat(before.width) * zoom, height = parseFloat(before.height) * zoom;
      const at = { left: rect.left + (rect.width - width) / 2, top: rect.top + (rect.height - height) / 2, width, height };
      const round = element.matches('.wb-list-bullet') ? [9, 9, 9, 9] : corners(element.matches('.wb-code-line') ? style : before);
      const border = element.matches('.wb-task-box') && paintOf(before.borderTopColor);
      if (border) {
        block(at, border, round);
        block({ left: at.left + zoom, top: at.top + zoom, width: width - 2 * zoom, height: height - 2 * zoom }, paint ?? border, round);
      } else if (paint) block(at, paint, round);
    }
    const edge = element.matches('.wb-quote:not(.wb-callout)') ? paintOf(style.borderLeftColor) : undefined;
    if (edge) block({ left: rect.left, top: rect.top, width: 2 * zoom, height: rect.height }, edge, [0, 0, 0, 0]);
    const rule = element.localName === 'hr' ? paintOf(style.borderTopColor) : undefined;
    if (rule) block({ left: rect.left, top: rect.top, width: rect.width, height: zoom }, rule, [0, 0, 0, 0]);
  }
  for (const icon of node.querySelectorAll<SVGSVGElement>('.wb-task-box > svg, .wb-callout-icon')) {
    const style = getComputedStyle(icon), paint = paintOf(style.color), path = icon.querySelector('path')?.getAttribute('d');
    if (!paint || !path || style.opacity === '0') continue;
    parts.push(`<svg ${place(icon.getBoundingClientRect())} viewBox="0 0 24 24" fill="none" ${filled(paint, 'stroke')} stroke-width="${parseFloat(style.strokeWidth) || 2}" stroke-linecap="round" stroke-linejoin="round"><path d="${path}"/></svg>`);
  }
  for (const math of node.querySelectorAll('.katex-html')) {
    const picture = mathPicture(math, zoom);
    if (!picture) continue;
    const id = `math-${crypto.randomUUID()}`, at = place(new DOMRect(picture.left, picture.top, picture.width, picture.height));
    parts.push(`<mask id="${id}"><image ${at} href="${picture.url}"/></mask><rect ${at}${ink(getComputedStyle(math).color)} mask="url(#${id})"/>`);
  }
  for (const card of node.querySelectorAll('.wb-note-embed')) {
    parts.push(`<rect ${place(card.getBoundingClientRect())} rx="7" fill="none" stroke="#d8cfca"/>`);
  }
  for (const picture of [...node.querySelectorAll<HTMLImageElement | HTMLCanvasElement | HTMLVideoElement>('img, canvas, video')].slice(0, 12)) {
    const rect = picture.getBoundingClientRect();
    if (!rect.width || !rect.height) continue;
    const invert = !!picture.closest('.wb-image-invert');
    const themed = picture instanceof HTMLImageElement ? themedPictures.get(picture) : undefined;
    if (themed) {
      // `darkBoard` swaps these two.
      const light = raster(themed.light, rect.width / zoom, invert), dark = raster(themed.dark, rect.width / zoom, invert);
      if (light && dark) {
        parts.push(`<image class="in-light" ${place(rect)} href="${light}"/><image class="in-dark" display="none" ${place(rect)} href="${dark}"/>`);
        continue;
      }
    }
    const url = raster(picture, rect.width / zoom, invert);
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
    if (!parent || !text.nodeValue?.trim() || parent.closest('button, svg, style, audio, video, .katex, .wb-code-fence')) continue;
    const style = getComputedStyle(parent);
    if (style.visibility === 'hidden' || style.opacity === '0' || /^(?:transparent|rgba\(.*, 0\))$/.test(style.color)) continue;
    const size = parseFloat(style.fontSize);
    const lines = new Set<string>();
    for (let up: Element | null = parent; up && up !== node; up = up.parentElement) {
      for (const line of getComputedStyle(up).textDecorationLine.split(' ')) if (line === 'underline' || line === 'line-through') lines.add(line);
    }
    const look = [`font-size="${n(size)}"`, Number(style.fontWeight) >= 600 && 'font-weight="700"', style.fontStyle === 'italic' && 'font-style="italic"',
      /mono|menlo|consolas/i.test(style.fontFamily.split(',').slice(0, 2).join()) && 'font-family="ui-monospace, Menlo, Consolas, monospace"',
      ink(style.color).trim(), lines.size && `text-decoration="${[...lines].join(' ')}"`].filter(Boolean).join(' ');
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
  const width = Math.ceil(d(box.width)), height = Math.ceil(d(box.height)), svg = parts.join('');
  // An inner SVG crops what it holds.
  return { width, height, svg: node.matches('.tall') ? `<svg width="${width}" height="${height}">${svg}</svg>` : svg };
}

export type BoardEmbeds = {
  /** A read-only editor that renders one embed or Markdown block exactly as a note would. */
  state(source: string): EditorState;
  /** Changes whenever the embedded file is replaced, edited or found. */
  stamp(source: string): string;
  open(source: string): void;
  copy(text: string): Promise<void>;
  /** The text on the clipboard, or nothing if it holds none. */
  clipboard(): Promise<string>;
  follow(link: TextLink, inNewTab: boolean): void;
  missing(link: TextLink): boolean;
};

type Embedded = { /** What its preview is saved under. */ key: string; source: string; stamp: string };

export function embedHost(embeds: BoardEmbeds, captured: (key: string, preview: EmbedPreview) => void, sized: (key: string, width: number, height: number) => void) {
  return (node: HTMLElement, initial: Embedded) => {
    let current = initial;
    let view: EditorView | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (node.querySelector('[aria-busy="true"]')) return;
        // Equations are drawn with their fonts.
        if (document.fonts?.status === 'loading') { void document.fonts.ready.then(() => { if (node.isConnected) changed(); }); return; }
        const preview = capturePreview(node);
        if (preview) captured(current.key, preview);
      }, 350);
    };
    const resized = new ResizeObserver(([entry]) => {
      const [size] = entry.borderBoxSize;
      if (size.inlineSize && size.blockSize && !node.querySelector('[aria-busy="true"]')) sized(current.key, Math.ceil(size.inlineSize), Math.ceil(size.blockSize));
      changed();
    });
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
        if (next.source === current.source && next.stamp === current.stamp) {
          if (next.key !== current.key) {
            current = next;
            // Observing afresh reports the size even if it is the same.
            resized.unobserve(node);
            resized.observe(node);
          }
          return;
        }
        const picture = next.stamp === current.stamp && embedPicture(next.source);
        const same = picture && embedPicture(current.source) && sizeEmbed(next.source) === sizeEmbed(current.source);
        current = next;
        if (same && resizeImage(node, picture)) { resized.unobserve(node); resized.observe(node); }
        else load();
      },
      destroy() { clearTimeout(timer); resized.disconnect(); mutated.disconnect(); view?.destroy(); },
    };
  };
}
