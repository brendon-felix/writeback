export const galleryGap = 14;

export function galleryTracks(width: number, target: number) {
  const columns = Math.max(1, Math.floor((width + galleryGap) / (target + galleryGap)));
  return { columns, cardWidth: Math.max(0, (width - (columns - 1) * galleryGap) / columns) };
}

// Keep DOM order independent of layout so resizing never remounts cards or moves focus.
export function packGallery(heights: readonly number[], columns: number) {
  const ends = Array<number>(columns).fill(0);
  const positions = heights.map(height => {
    let column = 0;
    for (let i = 1; i < columns; i++) if (ends[i] < ends[column]) column = i;
    const top = ends[column];
    ends[column] += height + galleryGap;
    return { column, top };
  });
  return { positions, height: Math.max(0, Math.max(...ends) - galleryGap) };
}
