import { describe, expect, it } from 'vitest';
import { restoreTabActivity, tabIdleMs, tabsToKeep } from './tab-lifecycle';

const now = 2 * tabIdleMs;

describe('tab lifecycle', () => {
  it('gives legacy tabs a full grace period and ignores invalid or unrelated metadata', () => {
    const tabs = ['', 'legacy', 'invalid', 'future', 'pinned'];
    const activity = restoreTabActivity(tabs, {
      invalid: { lastUsed: -1, pinned: 'true' },
      future: { lastUsed: now + 100 },
      pinned: { lastUsed: 0, pinned: true },
      removed: { lastUsed: 0, pinned: true },
    }, now);
    expect([...activity]).toEqual([
      ['legacy', { lastUsed: now, pinned: false }],
      ['invalid', { lastUsed: now, pinned: false }],
      ['future', { lastUsed: now, pinned: false }],
      ['pinned', { lastUsed: 0, pinned: true }],
    ]);
    expect(tabsToKeep(tabs, activity, now + tabIdleMs - 1, () => false)).toBe(tabs);
    expect(tabsToKeep(tabs, activity, now + tabIdleMs, () => false)).toEqual(['', 'pinned']);
  });

  it('only closes expired, unprotected tabs and preserves their neighbors’ order', () => {
    const tabs = ['old', 'visible', 'recent', 'dirty', 'pending', 'failed', 'pinned'];
    const activity = restoreTabActivity(tabs, {
      old: { lastUsed: now - tabIdleMs },
      visible: { lastUsed: 0 },
      recent: { lastUsed: now - tabIdleMs + 1 },
      dirty: { lastUsed: 0 },
      pending: { lastUsed: 0 },
      failed: { lastUsed: 0 },
      pinned: { lastUsed: 0, pinned: true },
    }, now);
    const protectedIds = new Set(['visible', 'dirty', 'pending', 'failed']);
    expect(tabsToKeep(tabs, activity, now, id => protectedIds.has(id))).toEqual(tabs.slice(1));
    expect(activity.has('old')).toBe(true);
  });
});
