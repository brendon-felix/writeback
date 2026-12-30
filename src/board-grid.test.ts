import { describe, expect, it } from 'vitest';
import { lineHeight, textSize } from './board';
import { angleStep, gridDots, gridLines, gridStep, snapLine, snapRotation, snapToGrid } from './board-grid';

const degrees = (a: { x: number; y: number }, b: { x: number; y: number }) => (Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 360) % 180;

describe('whiteboard grid', () => {
  it('keeps lines 20 to 40 pixels apart at every zoom, on steps that nest', () => {
    for (let zoom = .1; zoom <= 4; zoom *= 1.07) {
      const step = gridStep(zoom);
      expect(step * zoom).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(step * zoom).toBeLessThan(40 + 1e-6);
      expect(Math.log2(step / 27) % 1).toBeCloseTo(0);
    }
    expect(gridStep(1)).toBe(27);
  });
  it('makes one line of new text exactly one step tall at actual size', () => {
    expect(textSize * lineHeight).toBe(gridStep(1));
  });
  it('snaps to square and isometric crossings', () => {
    expect(snapToGrid({ x: 29, y: -31 }, 'square', 20)).toEqual({ x: 20, y: -40 });
    const gap = 20 * Math.cos(Math.PI / 6);
    for (const [column, y] of [[1, 10], [-1, -10], [2, 20]]) {
      const at = snapToGrid({ x: column * gap + 2, y: y - 3 }, 'isometric', 20);
      expect(at.x).toBeCloseTo(column * gap);
      expect(at.y).toBeCloseTo(y);
    }
  });
  it('keeps the exact angle, with or without the grid', () => {
    const start = { x: 3, y: 7 };
    for (const grid of [undefined, { kind: 'square', step: 20 }, { kind: 'isometric', step: 20 }] as const) {
      for (let turn = 1; turn < 360; turn += 7) {
        const end = snapLine(start, { x: start.x + 200 * Math.cos(turn * Math.PI / 180), y: start.y + 200 * Math.sin(turn * Math.PI / 180) }, true, grid);
        const angle = degrees(start, end);
        expect(Math.abs(angle / angleStep - Math.round(angle / angleStep))).toBeLessThan(1e-6);
      }
    }
    expect(snapLine({ x: 0, y: 0 }, { x: 52, y: 47 }, true, { kind: 'square', step: 20 })).toMatchObject({ x: expect.closeTo(40), y: expect.closeTo(40) });
    expect(snapLine(start, { x: 50, y: 60 }, false)).toEqual({ x: 50, y: 60 });
  });
  it('turns to absolute steps from any start, and otherwise only settles on quarter turns', () => {
    expect(snapRotation(7, 30, true)).toBe(23);
    expect(snapRotation(0, -52, true)).toBe(-45);
    expect(snapRotation(350, 14, true)).toBe(10);
    expect(snapRotation(7, 30, false)).toBe(30);
    expect(snapRotation(7, 82, false)).toBe(83);
    expect(snapRotation(0, -179, false)).toBe(-180);
    expect(snapRotation(0, 2, false)).toBe(2);
    expect(snapRotation(20, 0, false)).toBe(0);
  });
  it('draws only the lines in view', () => {
    const { minor, major } = gridLines({ x: 0, y: 0, zoom: 1 }, 100, 100, 'square');
    expect((minor + major).match(/M/g)).toHaveLength(8);
    expect(major.match(/M/g)).toHaveLength(2);
    expect(gridLines({ x: -500, y: 90, zoom: .1 }, 800, 600, 'isometric').minor).not.toContain('NaN');
  });
  it('puts dots exactly where snapping does, and strong ones where strong lines cross', () => {
    const points = (path: string) => [...path.matchAll(/M(\S+) (\S+)h/g)].map(([, x, y]) => ({ x: +x - .5, y: +y - .5 }));
    const square = gridDots({ x: 0, y: 0, zoom: 1 }, 135, 135, 'square');
    expect(points(square.minor + square.major)).toHaveLength(36);
    expect(points(square.major)).toEqual([{ x: 0, y: 0 }, { x: 0, y: 108 }, { x: 108, y: 0 }, { x: 108, y: 108 }]);
    for (const kind of ['square', 'isometric'] as const) {
      const { minor, major } = gridDots({ x: -300, y: -300, zoom: 1 }, 600, 600, kind);
      for (const { x, y } of points(minor + major)) {
        const at = { x: x - 300, y: y - 300 }, snapped = snapToGrid(at, kind, 27);
        expect(Math.hypot(snapped.x - at.x, snapped.y - at.y)).toBeLessThan(1);
      }
      const gap = kind === 'square' ? 108 : 108 * Math.cos(Math.PI / 6);
      for (const { x, y } of points(major)) {
        const strong = snapToGrid({ x: x - 300, y: y - 300 }, kind, 108);
        expect(Math.hypot(strong.x - x + 300, strong.y - y + 300)).toBeLessThan(1);
        expect(Math.abs((x - 300) / gap - Math.round((x - 300) / gap))).toBeLessThan(.01);
      }
    }
  });
});
