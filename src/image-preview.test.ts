import { describe, expect, it } from 'vitest';
import { imageSpec } from './image-preview';

describe('image embed options', () => {
  it('accepts a wiki filename, width, or explicit width and height', () => {
    expect(imageSpec('Diagram.png', '', true)).toEqual({ label: 'Diagram.png', path: 'Diagram.png', mime: 'image/png', wiki: true, width: undefined, height: undefined });
    expect(imageSpec('Diagram.png', ' 300 ', true)).toMatchObject({ label: 'Diagram.png', width: 300, height: undefined });
    expect(imageSpec(' Attachments/Diagram.JPG#outline ', 'Site plan|640x480', true)).toMatchObject({ label: 'Site plan', path: 'Attachments/Diagram.JPG', width: 640, height: 480 });
    expect(imageSpec('Diagram.png', 'Site plan', true)).toMatchObject({ label: 'Site plan', width: undefined, height: undefined });
    expect(imageSpec('Diagram.png', '9999x9999', true)).toMatchObject({ width: 1920, height: 1440 });
  });

  it('leaves other embeds alone and does not expand vault scope', () => {
    expect(imageSpec('png', '', true)).toBeUndefined();
    expect(imageSpec('track.mp3', '', true)).toBeUndefined();
    expect(imageSpec('page.svg', '', true)).toBeUndefined();
    expect(imageSpec('https://example.test/Diagram.png', '300', true)).toBeUndefined();
    expect(imageSpec('https://example.test/Diagram.png', '300')).toEqual({ label: 'Open image', remote: 'https://example.test/Diagram.png' });
    expect(imageSpec('Assets/Site%20plan.png', '250')).toMatchObject({ path: 'Assets/Site plan.png', width: 250, wiki: false });
  });
});
