type RGB = [number, number, number];

const sampleSize = 32;
const luma = ([r, g, b]: RGB) => .213 * r + .715 * g + .072 * b;

/** A background must cover most of the perimeter with an essentially solid, opaque color. */
export function imageBackground(pixels: Uint8ClampedArray, width: number, height: number) {
  const edge: RGB[] = [];
  let count = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (x > 0 && x < width - 1 && y > 0 && y < height - 1) continue;
      const i = (y * width + x) * 4;
      count++;
      if (pixels[i + 3] >= 250) edge.push([pixels[i], pixels[i + 1], pixels[i + 2]]);
    }
  }
  if (!count || edge.length < count * .9) return;
  const median = ([0, 1, 2] as const).map(channel =>
    edge.map(color => color[channel]).sort((a, b) => a - b)[Math.floor(edge.length / 2)]) as RGB;
  if (edge.filter(color => color.every((channel, i) => Math.abs(channel - median[i]) <= 12)).length < count * .8) return;
  return { color: median, tone: luma(median) < 128 ? 'dark' : 'light' } as const;
}

// Match the CSS invert + hue-rotate filter when estimating the displayed background.
function invertedColor(color: RGB): RGB {
  const y = luma(color);
  return color.map(channel => Math.max(0, Math.min(255, 255 - 2 * y + channel))) as RGB;
}

/** Apply the same inversion to pixels, for pictures saved without CSS. */
export function invertPixels(pixels: Uint8ClampedArray) {
  for (let i = 0; i < pixels.length; i += 4) {
    const base = 255 - 2 * luma([pixels[i], pixels[i + 1], pixels[i + 2]]);
    for (let channel = i; channel < i + 3; channel++) pixels[channel] += base;
  }
}

/** Move the measured background toward black/white before screen/multiply blends it into paper. */
export function imageBackgroundLevels(color: RGB, dark: boolean) {
  // Limit the adjustment for saturated backgrounds so strongly colored artwork isn't crushed.
  const offset = Math.min(.5, (dark ? Math.max(...color) : 255 - Math.min(...color)) / 255);
  // brightness then contrast implements (value - offset) / (1 - offset) without clipping highlights.
  const levels = `brightness(${1 / (1 + offset)}) contrast(${(1 + offset) / (1 - offset)})`;
  return dark ? levels : `invert(1) ${levels} invert(1)`;
}

export function trackImageBackground(img: HTMLImageElement) {
  const clear = () => {
    delete img.dataset.imageBackground;
    img.style.removeProperty('--wb-image-levels');
    img.style.removeProperty('--wb-image-inverted-levels');
  };
  const inspect = () => {
    clear();
    if (!img.naturalWidth || !img.naturalHeight) return;
    try {
      const canvas = img.ownerDocument.createElement('canvas');
      canvas.width = Math.min(sampleSize, img.naturalWidth);
      canvas.height = Math.min(sampleSize, img.naturalHeight);
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const sample = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const background = imageBackground(sample.data, sample.width, sample.height);
      if (!background) return;
      const dark = background.tone === 'dark';
      img.style.setProperty('--wb-image-levels', imageBackgroundLevels(background.color, dark));
      img.style.setProperty('--wb-image-inverted-levels', imageBackgroundLevels(invertedColor(background.color), !dark));
      img.dataset.imageBackground = background.tone;
    } catch {
      // Some image formats or webviews cannot expose pixels; leave the image unblended.
    }
  };
  img.addEventListener('load', inspect);
  img.addEventListener('error', clear);
  if (img.complete && img.naturalWidth) inspect();
  return { destroy() {
    img.removeEventListener('load', inspect);
    img.removeEventListener('error', clear);
    clear();
  } };
}
