import { expect, test } from 'vitest';
import { galleryTracks, packGallery } from './gallery-masonry';

test('adds columns at preset thresholds and shares leftover width equally', () => {
  expect(galleryTracks(190, 234)).toEqual({ columns: 1, cardWidth: 190 });
  expect(galleryTracks(481, 234)).toEqual({ columns: 1, cardWidth: 481 });
  expect(galleryTracks(482, 234)).toEqual({ columns: 2, cardWidth: 234 });
  expect(galleryTracks(560, 234)).toEqual({ columns: 2, cardWidth: 273 });
  expect(galleryTracks(560, 312)).toEqual({ columns: 1, cardWidth: 560 });
});

test('packs each card into the shortest column without changing input order', () => {
  expect(packGallery([110, 75, 120, 55], 2)).toEqual({
    positions: [{ column: 0, top: 0 }, { column: 1, top: 0 }, { column: 1, top: 89 }, { column: 0, top: 124 }],
    height: 209,
  });
  expect(packGallery([], 2)).toEqual({ positions: [], height: 0 });
});
