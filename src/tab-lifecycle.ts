export const tabIdleMs = 12 * 60 * 60 * 1000;

export type TabActivity = { lastUsed: number; pinned: boolean };

export function restoreTabActivity(tabs: readonly string[], saved: unknown, now: number) {
  const entries = new Map<string, TabActivity>();
  for (const id of tabs) {
    if (!id) continue;
    const value = saved && typeof saved === 'object' && Object.hasOwn(saved, id)
      ? (saved as Record<string, Partial<TabActivity> | undefined>)[id] : undefined;
    const lastUsed = value?.lastUsed;
    entries.set(id, {
      lastUsed: typeof lastUsed === 'number' && Number.isFinite(lastUsed) && lastUsed >= 0 ? Math.min(lastUsed, now) : now,
      pinned: value?.pinned === true,
    });
  }
  return entries;
}

export function tabsToKeep(tabs: string[], activity: ReadonlyMap<string, TabActivity>, now: number, protect: (id: string) => boolean) {
  const kept = tabs.filter(id => {
    const entry = activity.get(id);
    return !id || !entry || entry.pinned || now - entry.lastUsed < tabIdleMs || protect(id);
  });
  return kept.length === tabs.length ? tabs : kept;
}
