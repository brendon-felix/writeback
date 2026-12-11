import mermaid from 'mermaid';
import { sanitizedSvg } from './svg-preview';

let sequence = 0;
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false, maxTextSize: 24_000, maxEdges: 200, suppressErrorRendering: true });

export async function renderMermaid(host: HTMLElement, source: string) {
  // The host controls Mermaid's configuration; note text is only diagram data.
  if (source.length > 24_000 || /%%\s*\{|^\s*---\s*$|\b(?:icon|img)\s*:/im.test(source)) throw new Error('Unsupported Mermaid directive.');
  const id = `wb-diagram-${++sequence}`;
  const { svg } = await mermaid.render(id, source);
  if (!host.isConnected) return;
  const clean = sanitizedSvg(new TextEncoder().encode(svg).buffer);
  const img = host.ownerDocument.createElement('img');
  img.alt = 'Mermaid diagram';
  const url = URL.createObjectURL(new Blob([clean], { type: 'image/svg+xml' }));
  const release = () => URL.revokeObjectURL(url);
  img.addEventListener('load', release, { once: true });
  img.addEventListener('error', () => { release(); host.textContent = 'Could not display this Mermaid diagram.'; }, { once: true });
  img.src = url;
  host.replaceChildren(img);
}
