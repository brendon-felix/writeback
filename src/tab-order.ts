export type DropSide = 'before' | 'after';

export function reorderTabs(tabs: string[], dragged: string, target: string, side: DropSide): string[] {
  if (dragged === target || !tabs.includes(dragged) || !tabs.includes(target)) return tabs;
  const next = tabs.filter(id => id !== dragged);
  next.splice(next.indexOf(target) + (side === 'after' ? 1 : 0), 0, dragged);
  return next.every((id, i) => id === tabs[i]) ? tabs : next;
}
