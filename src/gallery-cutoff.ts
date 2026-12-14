const target = 190;
const limit = target * 2;

// Include the complete block that crosses the target, but never split a
// normal block just to squeeze more content into a card.
export function galleryCutoff(bottoms: readonly number[], headings: readonly boolean[] = []) {
  let index = bottoms.findIndex(bottom => bottom >= target);
  if (index < 0) return;
  // Treat consecutive headings and the first body block as a group when cutting.
  if (headings[index]) {
    const body = headings.findIndex((heading, i) => i > index && !heading);
    if (body >= 0) index = body;
  }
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
    const headings = blocks.map(block => block.classList.contains('heading'));
    const cutoff = galleryCutoff(bottoms, headings);
    let height = cutoff?.height;
    let fade = false;
    if (cutoff?.overflow && cutoff.index !== undefined) {
      const block = blocks[cutoff.index];
      const proseEnd = block.hasAttribute('data-preview-prose') && !headings[cutoff.index]
        ? wrappedLineEnd(block, top, cutoff.height) : undefined;
      if (proseEnd !== undefined) {
        height = proseEnd;
        fade = true;
      } else {
        let previous = cutoff.index - 1;
        while (previous >= 0 && headings[previous]) previous--;
        if (previous >= 0) height = bottoms[previous];
        else if (cutoff.index > 0) height = 0;
        else fade = true;
      }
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
