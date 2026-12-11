// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizedSvg } from './svg-preview';

const svg = (source: string) => sanitizedSvg(new TextEncoder().encode(source).buffer);
const ns = 'http://www.w3.org/2000/svg';

describe('SVG image previews', () => {
  it('keeps graphics, local symbols, gradients and basic presentation styles', () => {
    const result = svg(`<svg xmlns="${ns}" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 40 20">
      <defs><linearGradient id="shade"><stop offset="0" stop-color="#abc"/></linearGradient><path id="glyph" d="M0 0L10 10"/></defs>
      <style>.chart {fill:url(#shade); stroke:#113344}</style>
      <g class="chart"><rect width="40" height="20"/><use xlink:href="#glyph" style="stroke-width:2"/></g>
    </svg>`);
    expect(result).toContain('viewBox="0 0 40 20"');
    expect(result).toContain('fill:url(#shade)');
    expect(result).toContain('xlink:href="#glyph"');
    expect(result).toContain('stroke-width:2');
    expect(result).toContain('<linearGradient');
  });

  it('does not pass through code, active foreign content, or external resources', () => {
    const result = svg(`<?xml-stylesheet href="https://example.test/remote.css"?>
      <svg xmlns="${ns}" xml:base="https://example.test/" onload="no()">
      <script>no()</script><foreignObject><p>do not display</p></foreignObject>
      <image href="https://example.test/a.png"/><use href="https://example.test/shape.svg#draw"/>
      <rect fill="url(https://example.test/remote)" style="stroke:url(https://example.test/remote); fill:blue"/>
      <style>@import "https://example.test/css"; .x {fill:red}</style></svg>`);
    for (const forbidden of ['example.test', 'onload', '<script', 'foreignObject', '<image', 'xml:base', '@import']) {
      expect(result).not.toContain(forbidden);
    }
    expect(result).toContain('style="fill:blue"');
  });

  it('rejects document types, other formats and malformed XML', () => {
    expect(() => svg(`<!DOCTYPE svg><svg xmlns="${ns}"/>`)).toThrow('not supported');
    expect(() => svg('<html/>')).toThrow('not a readable SVG');
    expect(() => svg(`<svg xmlns="${ns}"><g></svg>`)).toThrow('not a readable SVG');
  });
});
