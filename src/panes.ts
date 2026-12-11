export type Zone = 'left' | 'right' | 'top' | 'bottom' | 'center';
export type Leaf = { id: string; note: string };
export type Branch = { id: string; axis: 'x' | 'y'; ratio: number; first: Pane; second: Pane };
export type Pane = Leaf | Branch;
export type Box = { x: number; y: number; width: number; height: number };
export function paneBoxes(pane: Pane, box: Box = { x: 0, y: 0, width: 100, height: 100 }): { panes: (Box & Leaf)[]; dividers: (Box & { id: string; axis: Branch['axis']; ratio: number })[] } {
  if ('note' in pane) return { panes: [{ ...box, ...pane }], dividers: [] };
  const horizontal = pane.axis === 'x';
  const size = horizontal ? 'width' : 'height';
  const start = horizontal ? 'x' : 'y';
  const span = box[size] * pane.ratio;
  const first = paneBoxes(pane.first, { ...box, [size]: span });
  const second = paneBoxes(pane.second, { ...box, [start]: box[start] + span, [size]: box[size] - span });
  return { panes: [...first.panes, ...second.panes], dividers: [{ ...box, id: pane.id, axis: pane.axis, ratio: pane.ratio }, ...first.dividers, ...second.dividers] };
}

export const leaves = (pane: Pane): Leaf[] => 'note' in pane ? [pane] : [...leaves(pane.first), ...leaves(pane.second)];

export function replacePane(pane: Pane, id: string, change: (pane: Pane) => Pane): Pane {
  if (pane.id === id) return change(pane);
  return 'note' in pane ? pane : { ...pane, first: replacePane(pane.first, id, change), second: replacePane(pane.second, id, change) };
}

export function swapPanes(pane: Pane, first: Leaf, second: Leaf): Pane {
  if ('note' in pane) return pane.id === first.id ? second : pane.id === second.id ? first : pane;
  return { ...pane, first: swapPanes(pane.first, first, second), second: swapPanes(pane.second, first, second) };
}

export function removePane(pane: Pane, id: string): Pane | undefined {
  if (pane.id === id) return undefined;
  if ('note' in pane) return pane;
  const first = removePane(pane.first, id), second = removePane(pane.second, id);
  return first && second ? { ...pane, first, second } : first ?? second;
}

export function splitPane(pane: Pane, target: string, next: Leaf, branchId: string, zone: Exclude<Zone, 'center'>): Pane {
  const before = zone === 'left' || zone === 'top';
  return replacePane(pane, target, old => !('note' in old) ? old : ({
    id: branchId, axis: zone === 'left' || zone === 'right' ? 'x' : 'y', ratio: .5,
    first: before ? next : old, second: before ? old : next,
  }));
}

export function dropZone(rect: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>, x: number, y: number): Zone {
  const dx = (x - rect.left) / rect.width - .5;
  const dy = (y - rect.top) / rect.height - .5;
  if (Math.max(Math.abs(dx), Math.abs(dy)) < .23) return 'center';
  return Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'left' : 'right') : (dy < 0 ? 'top' : 'bottom');
}

export function restorePanes(value: unknown, tabs: string[]): Pane | undefined {
  const ids = new Set<string>(), notes = new Set<string>();
  function read(value: unknown, depth: number): Pane | undefined {
    if (!value || typeof value !== 'object' || depth > 3) return;
    const node = value as Partial<Leaf & Branch>;
    if (typeof node.id !== 'string' || ids.has(node.id)) return;
    ids.add(node.id);
    if (typeof node.note === 'string') {
      if (!tabs.includes(node.note) || notes.has(node.note) || notes.size >= 4) return;
      notes.add(node.note);
      return { id: node.id, note: node.note };
    }
    if (node.axis !== 'x' && node.axis !== 'y') return;
    const first = read(node.first, depth + 1), second = read(node.second, depth + 1);
    const ratio = Number.isFinite(node.ratio) ? Math.min(.75, Math.max(.25, node.ratio!)) : .5;
    return first && second ? { id: node.id, axis: node.axis, ratio, first, second } : first ?? second;
  }
  return read(value, 0);
}
