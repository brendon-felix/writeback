import { expect, it } from 'vitest';
import { reuseFiles, sameLinkTargets } from './attachment-tab';
import type { NoteSummary } from './native';

const file = (id: string, modifiedMs = 1): NoteSummary => ({ id, title: id, path: `${id}.md`, group: 'Workspace', modifiedMs });

it('keeps unchanged files, and the list itself when nothing changed', () => {
  const before = [file('a'), file('b')];
  expect(reuseFiles(before, [file('a'), file('b')])).toBe(before);
  const after = reuseFiles(before, [file('a'), file('b', 2)]);
  expect(after).not.toBe(before);
  expect(after[0]).toBe(before[0]);
  expect(after[1].modifiedMs).toBe(2);
  expect(reuseFiles(before, [file('a')])).toHaveLength(1);
});

it('ignores timestamps, but not paths or membership, when comparing link targets', () => {
  const before = [file('a'), file('b')];
  expect(sameLinkTargets(before, [file('a', 5), file('b')])).toBe(true);
  expect(sameLinkTargets(before, [file('a'), { ...file('b'), path: 'Moved/b.md' }])).toBe(false);
  expect(sameLinkTargets(before, [file('a')])).toBe(false);
});
