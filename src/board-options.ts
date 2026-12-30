import { inkPatterns, lineRoutes, shapeKinds, type InkPattern, type LineRoute, type ShapeKind } from './board';
import { gridKinds, gridStyles, type GridKind, type GridStyle } from './board-grid';

export type BoardTool = 'select' | 'text' | 'draw' | 'line' | 'shape' | 'erase';
export type BoardOptions = {
  grid: boolean; gridKind: GridKind; gridStyle: GridStyle; snap: boolean; snapAngle: boolean; guides: boolean;
  size: number; shape: ShapeKind; filled: boolean; route: LineRoute; tail: boolean; head: boolean; pattern: InkPattern;
};
export const thicknesses = [1, 2, 4, 8, 14, 24, 40, 64, 96] as const;

export const defaultSize = 4;

const defaults: BoardOptions = {
  grid: false, gridKind: 'square', gridStyle: 'lines', snap: false, snapAngle: false, guides: true,
  size: defaultSize, shape: 'rectangle', filled: false, route: 'straight', tail: false, head: true, pattern: 'solid',
};
const allowed: Partial<Record<keyof BoardOptions, readonly unknown[]>> = {
  gridKind: gridKinds, gridStyle: gridStyles, size: thicknesses, shape: shapeKinds, route: lineRoutes, pattern: inkPatterns,
};
const key = 'writeback.board';

/** The options last used on any board. Anything missing or unknown falls back to its default. */
export function loadOptions(): BoardOptions {
  const options = { ...defaults };
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? '{}');
    for (const name of Object.keys(defaults) as (keyof BoardOptions)[]) {
      const value = saved?.[name];
      if (allowed[name] ? allowed[name].includes(value) : typeof value === 'boolean') Object.assign(options, { [name]: value });
    }
  } catch { /* Optional. */ }
  return options;
}

export function saveOptions(options: BoardOptions) {
  try { localStorage.setItem(key, JSON.stringify(options)); } catch { /* Optional. */ }
}
