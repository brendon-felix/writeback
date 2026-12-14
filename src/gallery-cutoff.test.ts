import { expect, test } from 'vitest';
import { galleryCutoff } from './gallery-cutoff';

test('keeps short excerpts and finishes the block crossing the target', () => {
  expect(galleryCutoff([84, 150])).toBeUndefined();
  expect(galleryCutoff([84, 240])).toBeUndefined();
  expect(galleryCutoff([84, 240, 310])).toEqual({ height: 240, overflow: false });
});

test('keeps a heading with its first body block when it fits', () => {
  expect(galleryCutoff([170, 192, 214, 265, 300], [false, true, true, false, false])).toEqual({ height: 265, overflow: false });
  expect(galleryCutoff([170, 192], [false, true])).toBeUndefined();
  expect(galleryCutoff([170, 192, 450], [false, true, false])).toEqual({ height: 380, overflow: true, index: 2 });
});

test('asks for a wrap-point cutoff only when a block exceeds the hard limit', () => {
  expect(galleryCutoff([84, 500])).toEqual({ height: 380, overflow: true, index: 1 });
  expect(galleryCutoff([470])).toEqual({ height: 380, overflow: true, index: 0 });
});
