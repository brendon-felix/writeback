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

test('finishes a list that crosses the target, including one introduced by headings', () => {
  const list = { id: 1 };
  expect(galleryCutoff([170, 192, 230, 268, 305], [], [undefined, list, list, list])).toEqual({ height: 268, overflow: false });
  expect(galleryCutoff([160, 194, 215, 260, 302, 345], [false, true, true], [undefined, undefined, undefined, list, list]))
    .toEqual({ height: 302, overflow: false });
});

test('cuts before an oversized heading and list only when there is enough preceding content', () => {
  const list = { id: 1 };
  const headings = [false, true];
  const lists = [undefined, undefined, list, list, list];
  expect(galleryCutoff([125, 150, 195, 335, 400], headings, lists)).toEqual({ height: 125, overflow: false });
  expect(galleryCutoff([20, 45, 70, 235, 400], headings, lists)).toEqual({ height: 380, overflow: true, index: 4, listStart: 2 });
});

test('fades a source-truncated list even when the remaining rows are short', () => {
  expect(galleryCutoff([24, 50, 76], [true], [undefined, { id: 1 }, { id: 1, incomplete: true }]))
    .toEqual({ height: 76, overflow: true, index: 2, listStart: 1 });
});

test('asks for a wrap-point cutoff only when a block exceeds the hard limit', () => {
  expect(galleryCutoff([84, 500])).toEqual({ height: 380, overflow: true, index: 1 });
  expect(galleryCutoff([470])).toEqual({ height: 380, overflow: true, index: 0 });
});
