import { describe, expect, it } from 'vitest';
import { imageBackground, imageBackgroundLevels } from './image-appearance';

type Pixel = [number, number, number, number];
const size = 8;
const raster = (pixel: (x: number, y: number) => Pixel) => Uint8ClampedArray.from(
  Array.from({ length: size * size }, (_, i) => pixel(i % size, Math.floor(i / size))).flat(),
);

const dark: Pixel = [45, 50, 60, 255];
const light: Pixel = [226, 228, 230, 255];
const clear: Pixel = [0, 0, 0, 0];
const sample = (pixel: (x: number, y: number) => Pixel) => imageBackground(raster(pixel), size, size);

describe('image background detection', () => {
  it('uses the opaque perimeter, not the artwork in the middle or a stray edge pixel', () => {
    expect(sample((x, y) => (x > 0 && x < 7 && y > 0 && y < 7) || (x === 0 && y === 0) ? light : dark))
      .toEqual({ color: dark.slice(0, 3), tone: 'dark' });
    expect(sample((x, y) => x === 0 && y === 0 ? dark : light))
      .toEqual({ color: light.slice(0, 3), tone: 'light' });
  });

  it('leaves transparent and translucent backgrounds alone', () => {
    expect(sample((x, y) => x > 0 && x < 7 && y > 0 && y < 7 ? light : clear)).toBeUndefined();
    expect(sample(() => [255, 255, 255, 200])).toBeUndefined();
  });

  it('does not infer a background from a non-uniform edge', () => {
    expect(sample(x => x < 4 ? light : dark)).toBeUndefined();
  });
});

describe('image background normalization', () => {
  it('maps a near-black or near-white backdrop to the neutral color for its blend mode', () => {
    for (const [channel, isDark] of [[56, true], [224, false]] as const) {
      let value = channel / 255;
      for (const [, fn, amount] of imageBackgroundLevels([channel, channel, channel], isDark).matchAll(/(\w+)\(([^)]+)\)/g)) {
        value = fn === 'invert' ? 1 - value : fn === 'brightness' ? value * Number(amount) : (value - .5) * Number(amount) + .5;
      }
      expect(value).toBeCloseTo(isDark ? 0 : 1);
    }
  });
});
