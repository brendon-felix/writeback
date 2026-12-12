type GallerySnapshot = { element: HTMLElement; rect: DOMRect; scroll: number };

export function captureGallery(source: HTMLElement): GallerySnapshot | undefined {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches || !source.animate) return;
  const rect = source.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const element = source.cloneNode(true) as HTMLElement;
  element.removeAttribute('id');
  element.removeAttribute('data-gallery-scroll');
  return { element, rect, scroll: source.scrollTop };
}

// Animate an inert copy so the real destination can lay out, receive focus,
// and keep its own scroll position throughout the transition.
export function moveGallery(host: HTMLElement, bounds: DOMRect, shot: GallerySnapshot | undefined, target: DOMRect, reverse = false): Animation | undefined {
  if (!shot || !target.width || !target.height) return;
  const { element, rect, scroll } = shot;
  const layer = document.createElement('div');
  layer.className = 'gallery-motion';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  const pane = host.getBoundingClientRect();
  Object.assign(layer.style, { position: 'absolute', inset: 'auto', left: `${bounds.left - pane.left}px`, top: `${bounds.top - pane.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, overflow: 'hidden', pointerEvents: 'none', zIndex: '4' });
  Object.assign(element.style, { position: 'absolute', inset: 'auto', left: `${rect.left - bounds.left}px`, top: `${rect.top - bounds.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, margin: '0', transformOrigin: 'top left' });
  layer.append(element);
  host.append(layer);
  element.scrollTop = scroll;
  const start = reverse ? { transform: 'none', borderRadius: '0px' } : { width: `${rect.width}px`, height: `${rect.height}px`, transform: 'none', borderRadius: '16px' };
  const translate = `translate(${target.left - rect.left}px, ${target.top - rect.top}px)`;
  const end = reverse
    ? { transform: `${translate} scale(${target.width / rect.width}, ${target.height / rect.height})`, borderRadius: '24px' }
    : { width: `${target.width}px`, height: `${target.height}px`, transform: translate, borderRadius: '0px' };
  const motion = element.animate([
    { ...start, opacity: 1 },
    { opacity: reverse ? .85 : .68, offset: .62 },
    { ...end, opacity: 0 },
  ], { duration: reverse ? 280 : 320, easing: 'cubic-bezier(.22,.72,.24,1)', fill: 'both' });
  void motion.finished.then(() => layer.remove(), () => layer.remove());
  return motion;
}
