import { lineRoutes, shapeKinds, type LineRoute, type ShapeKind } from './board';
import { angleModes, gridKinds, type AngleMode, type GridKind } from './board-grid';

export type BoardTool = 'draw' | 'line' | 'shape' | 'select' | 'erase';
export type BoardOptions = {
  grid: boolean; gridKind: GridKind; snap: boolean; angle: AngleMode;
  size: number; shape: ShapeKind; filled: boolean; route: LineRoute; tail: boolean; head: boolean;
};
export const thicknesses = [1, 2, 4, 8, 14, 24] as const;

const defaults: BoardOptions = {
  grid: false, gridKind: 'square', snap: false, angle: 'free',
  size: 4, shape: 'rectangle', filled: false, route: 'straight', tail: false, head: true,
};
const allowed: Partial<Record<keyof BoardOptions, readonly unknown[]>> = {
  gridKind: gridKinds, angle: Object.keys(angleModes), size: thicknesses, shape: shapeKinds, route: lineRoutes,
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
