import { describe, expect, it } from 'vitest';
import { angleModes, gridLines, gridStep, snapLine, snapToGrid, type AngleMode } from './board-grid';

const degrees = (a: { x: number; y: number }, b: { x: number; y: number }) => (Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI + 360) % 180;

describe('whiteboard grid', () => {
  it('keeps lines 14 to 28 pixels apart at every zoom, on steps that nest', () => {
    for (let zoom = .1; zoom <= 4; zoom *= 1.07) {
      const step = gridStep(zoom);
      expect(step * zoom).toBeGreaterThanOrEqual(14 - 1e-6);
      expect(step * zoom).toBeLessThan(28 + 1e-6);
      expect(Math.log2(step / 20) % 1).toBeCloseTo(0);
    }
    expect(gridStep(1)).toBe(20);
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
    for (const mode of Object.keys(angleModes) as AngleMode[]) for (const grid of [undefined, { kind: 'square', step: 20 }, { kind: 'isometric', step: 20 }] as const) {
      if (mode === 'free') continue;
      for (let turn = 1; turn < 360; turn += 7) {
        const end = snapLine(start, { x: start.x + 200 * Math.cos(turn * Math.PI / 180), y: start.y + 200 * Math.sin(turn * Math.PI / 180) }, mode, grid);
        const angle = degrees(start, end);
        expect(Math.min(...angleModes[mode].angles.map(allowed => Math.min(Math.abs(angle - allowed), 180 - Math.abs(angle - allowed))))).toBeLessThan(1e-6);
      }
    }
    expect(snapLine({ x: 0, y: 0 }, { x: 52, y: 47 }, 'diagonal', { kind: 'square', step: 20 })).toMatchObject({ x: expect.closeTo(40), y: expect.closeTo(40) });
    expect(snapLine(start, { x: 50, y: 60 }, 'free')).toEqual({ x: 50, y: 60 });
  });
  it('draws only the lines in view', () => {
    const { minor, major } = gridLines({ x: 0, y: 0, zoom: 1 }, 100, 100, 'square');
    expect((minor + major).match(/M/g)).toHaveLength(12);
    expect(major.match(/M/g)).toHaveLength(4);
    expect(gridLines({ x: -500, y: 90, zoom: .1 }, 800, 600, 'isometric').minor).not.toContain('NaN');
  });
});
