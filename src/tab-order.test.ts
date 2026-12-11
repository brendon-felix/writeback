import { expect, it } from 'vitest';
import { reorderTabs } from './tab-order';

it('moves tabs to either side of a target without changing their IDs', () => {
  const tabs = ['welcome', 'course', '', 'project'];
  expect(reorderTabs(tabs, 'welcome', 'project', 'after')).toEqual(['course', '', 'project', 'welcome']);
  expect(reorderTabs(tabs, 'project', 'welcome', 'before')).toEqual(['project', 'welcome', 'course', '']);
  expect(reorderTabs(tabs, '', 'welcome', 'before')).toEqual(['', 'welcome', 'course', 'project']);
  expect(tabs).toEqual(['welcome', 'course', '', 'project']);
});

it('ignores canceled, stale, and already-in-place drops', () => {
  const tabs = ['a', 'b', 'c'];
  expect(reorderTabs(tabs, 'a', 'b', 'before')).toBe(tabs);
  expect(reorderTabs(tabs, 'a', 'a', 'after')).toBe(tabs);
  expect(reorderTabs(tabs, 'missing', 'b', 'before')).toBe(tabs);
  expect(reorderTabs(tabs, 'a', 'missing', 'after')).toBe(tabs);
});
