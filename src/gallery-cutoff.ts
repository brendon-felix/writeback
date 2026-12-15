const target = 190;
const limit = target * 2;

type ListRow = { id: number; incomplete?: boolean };

// Include the complete block that crosses the target, grouping consecutive
// headings with their first body block and treating a list as one block.
export function galleryCutoff(bottoms: readonly number[], headings: readonly boolean[] = [], lists: readonly (ListRow | undefined)[] = []) {
  let index = bottoms.findIndex((bottom, i) => bottom >= target || lists[i]?.incomplete);
  if (index < 0) return;
  if (headings[index] && !lists[index]) {
    let body = index + 1;
    while (headings[body] && !lists[body]) body++;
    if (body < bottoms.length) index = body;
  }
  const list = lists[index];
  if (list) {
    let listStart = index;
    while (lists[listStart - 1]?.id === list.id) listStart--;
    while (lists[index + 1]?.id === list.id) index++;
    if (bottoms[index] > limit || lists[index]?.incomplete) {
      let previous = listStart - 1;
      while (headings[previous] && !lists[previous]) previous--;
      // Prefer a clean boundary when earlier content already fills a substantial preview.
      if (bottoms[previous] >= target / 2) return { height: bottoms[previous], overflow: false };
      return { height: Math.min(limit, bottoms[index]), overflow: true, index, listStart };
    }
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
    const lists = blocks.map(block => block.dataset.previewList === undefined ? undefined
      : { id: Number(block.dataset.previewList), incomplete: block.hasAttribute('data-preview-list-incomplete') });
    const cutoff = galleryCutoff(bottoms, headings, lists);
    let height = cutoff?.height;
    let fade = false;
    if (cutoff?.overflow && cutoff.listStart !== undefined) {
      fade = true;
      const { listStart } = cutoff;
      const firstClipped = bottoms.findIndex((bottom, i) => i >= listStart && bottom > cutoff.height);
      if (firstClipped >= 0) {
        const block = blocks[firstClipped];
        const proseEnd = block.hasAttribute('data-preview-prose') && !headings[firstClipped]
          ? wrappedLineEnd(block, top, cutoff.height) : undefined;
        height = proseEnd ?? (firstClipped > listStart ? bottoms[firstClipped - 1] : cutoff.height);
      }
    } else if (cutoff?.overflow && cutoff.index !== undefined) {
      const block = blocks[cutoff.index];
      const proseEnd = block.hasAttribute('data-preview-prose') && !headings[cutoff.index]
        ? wrappedLineEnd(block, top, cutoff.height) : undefined;
      if (proseEnd !== undefined) {
        height = proseEnd;
        fade = true;
      } else {
        let previous = cutoff.index - 1;
        while (headings[previous] && !lists[previous]) previous--;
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
