const target = 190;
const limit = target * 2;

// Include the complete block that crosses the target, but never split a
// normal block just to squeeze more content into a card.
export function galleryCutoff(bottoms: readonly number[]) {
  const index = bottoms.findIndex(bottom => bottom >= target);
  if (index < 0) return;
  const bottom = bottoms[index];
  if (bottom <= limit) return index === bottoms.length - 1 ? undefined : { height: bottom, overflow: false };
  return { height: limit, overflow: true, index };
}

function wrappedLineEnd(block: HTMLElement, top: number, limit: number) {
  const doc = block.ownerDocument;
  const range = doc.createRange();
  range.selectNodeContents(block);
  const rects = [...range.getClientRects()].filter(rect => rect.height > 0);
  const ends = rects.map(rect => rect.bottom - top).sort((a, b) => b - a);
  return ends.find(end => end <= limit && rects.every(rect => rect.top >= top + end - 0.1 || rect.bottom <= top + end + 0.1));
}

export function fitGalleryPreview(content: HTMLElement) {
  const preview = content.parentElement!;
  const resize = new ResizeObserver(() => {
    const top = content.getBoundingClientRect().top;
    const blocks = [...content.children] as HTMLElement[];
    const bottoms = blocks.map(block => block.getBoundingClientRect().bottom - top);
    const cutoff = galleryCutoff(bottoms);
    let height = cutoff?.height;
    let fade = false;
    if (cutoff?.overflow && cutoff.index !== undefined) {
      const previous = bottoms[cutoff.index - 1];
      const block = blocks[cutoff.index];
      if (block.hasAttribute('data-preview-prose')) {
        height = wrappedLineEnd(block, top, cutoff.height) ?? previous ?? cutoff.height;
        fade = previous === undefined || height > previous;
      } else if (previous !== undefined) height = previous;
      else fade = true;
    }
    preview.style.maxHeight = height === undefined ? '' : `${height}px`;
    preview.toggleAttribute('data-preview-fade', fade);
  });
  resize.observe(content);
  return { destroy() {
    resize.disconnect();
    preview.style.removeProperty('max-height');
    preview.removeAttribute('data-preview-fade');
  } };
}
