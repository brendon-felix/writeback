import { describe, expect, it } from 'vitest';
import type { NoteSummary } from './native';
import { ancestors, buildVaultTree, canMove, relocatedPaths, vaultPaths } from './vault-tree';

const note = (id: string, path: string, group: NoteSummary['group'] = 'Workspace'): NoteSummary =>
  ({ id, path, group, title: 'Different display title', modifiedMs: 0 });

describe('vault tree', () => {
  it('includes empty folders and implied ancestors and uses natural filename ordering', () => {
    const tree = buildVaultTree(['Z/Empty', 'A'], [note('10', 'A/Note 10.md'), note('2', 'A/Note 2.md'), note('lost', 'Implicit/Nested/Note.md'), note('ext', 'Nope.md', 'Files')]);
    expect(tree.folders.map(folder => folder.path)).toEqual(['A', 'Implicit', 'Z']);
    expect(tree.folders[0].notes.map(item => item.id)).toEqual(['2', '10']);
    expect(tree.folders[2].folders[0]).toEqual({ path: 'Z/Empty', folders: [], notes: [] });
    expect(tree.notes).toEqual([]);
    expect(ancestors('Implicit/Nested/Note.md')).toEqual(['Implicit/Nested', 'Implicit']);
  });

  it('rejects no-op and descendant destinations but permits a similarly named sibling', () => {
    expect(canMove('Work/Notes', 'folder', 'Work')).toBe(false);
    expect(canMove('Work/Notes', 'folder', 'Work/Notes/Child')).toBe(false);
    expect(canMove('Work/Notes', 'folder', 'Work/Notes-old')).toBe(true);
    expect(canMove('Work/Note.md', 'note', '')).toBe(true);
  });

  it('remaps descendants without touching similarly prefixed folders or local files', () => {
    const old = vaultPaths([note('open', 'Work/Notes/Note.md'), note('outside', 'Work/Notes-old/Note.md'), note('local', 'Work/Notes/Note.md', 'Files')]);
    const next = [note('moved', 'Archive/Notes/Note.md')];
    expect([...relocatedPaths(old, next, 'Work/Notes', 'Archive/Notes')]).toEqual([['open', 'moved']]);
    expect([...relocatedPaths(old, [], 'Work/Notes')]).toEqual([['open', undefined]]);
  });
});
