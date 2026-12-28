import mermaid from 'mermaid';
import { svgPicture, themedPictures } from './image-preview';
import { sanitizedSvg } from './svg-preview';

let sequence = 0;
const config = { startOnLoad: false, securityLevel: 'strict', htmlLabels: false, maxTextSize: 24_000, maxEdges: 200, suppressErrorRendering: true } as const;

// Mermaid's theme is global, so diagrams are drawn one at a time.
let queue: Promise<unknown> = Promise.resolve();
function draw(source: string, dark: boolean): Promise<string> {
  const drawn = queue.then(async () => {
    mermaid.initialize({ ...config, theme: dark ? 'dark' : 'default' });
    const { svg } = await mermaid.render(`wb-diagram-${++sequence}`, source);
    // The sanitizer refuses stylesheets with at-rules. Pictures don't need the animations.
    const still = svg.replace(/@keyframes[^{}]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
    return sanitizedSvg(new TextEncoder().encode(still).buffer);
  });
  queue = drawn.catch(() => {});
  return drawn;
}

export async function renderMermaid(host: HTMLElement, source: string) {
  // The host controls Mermaid's configuration; note text is only diagram data.
  if (source.length > 24_000 || /%%\s*\{|^\s*---\s*$|\b(?:icon|img)\s*:/im.test(source)) throw new Error('Unsupported Mermaid directive.');
  const doc = host.ownerDocument;
  const theme = doc.defaultView?.matchMedia?.('(prefers-color-scheme: dark)');
  const [light, dark] = [await draw(source, false), await draw(source, true)];
  const pictures = { light: await svgPicture(doc, light), dark: await svgPicture(doc, dark) };
  // Mermaid sizes its SVG to its container. Whiteboards have none, so tell them the drawing's own width.
  const width = Number(/\bviewBox="[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)/.exec(light)?.[1]);
  const show = () => {
    // Diagrams have no teardown of their own; stop following the theme once this one is gone.
    if (!host.isConnected) { theme?.removeEventListener('change', show); return; }
    const img = pictures[theme?.matches ? 'dark' : 'light'];
    const old = host.querySelector('img');
    if (old) old.replaceWith(img); else host.replaceChildren(img);
  };
  for (const img of [pictures.light, pictures.dark]) {
    img.alt = 'Mermaid diagram';
    if (width) img.style.setProperty('--wb-diagram-width', `${Math.ceil(width)}px`);
    themedPictures.set(img, pictures);
  }
  theme?.addEventListener('change', show);
  show();
}
