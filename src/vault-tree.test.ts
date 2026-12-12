import { describe, expect, it } from 'vitest';
import type { NoteSummary } from './native';
import { ancestors, batchMoveProblem, buildVaultTree, canMove, relocatedPaths, topLevelTargets, treeRange, vaultPaths, visibleTargets, type VaultTarget } from './vault-tree';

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

  it('selects a reversible range in visible file-tree order, excluding root and collapsed children', () => {
    const tree = buildVaultTree(['A', 'B'], [note('1', 'A/A.md'), note('2', 'B/B.md'), note('3', 'C.md')]);
    const rows = visibleTargets(tree, new Set(['A']));
    expect(rows.map(item => item.path)).toEqual(['A', 'A/A.md', 'B', 'C.md']);
    expect(treeRange(rows, 'A/A.md', 'C.md')).toEqual(['A/A.md', 'B', 'C.md']);
    expect(treeRange(rows, 'A/A.md', 'B')).toEqual(['A/A.md', 'B']);
    expect(treeRange(rows, 'B', 'A')).toEqual(['A', 'A/A.md', 'B']);
    expect(treeRange(rows, '', 'B')).toEqual(['B']);
  });

  it('mutates selected folders once and preflights conflicting batch destinations', () => {
    const entries: VaultTarget[] = [
      { path: '', entry: 'folder' }, { path: 'A/Note.md', entry: 'note' },
      { path: 'A', entry: 'folder' }, { path: 'B/Note.md', entry: 'note' }, { path: 'A', entry: 'folder' },
    ];
    const top = topLevelTargets(entries);
    expect(top.map(item => item.path)).toEqual(['A', 'B/Note.md']);
    expect(batchMoveProblem(top, 'A/Sub', new Set())).toMatch(/outside/);
    expect(batchMoveProblem(top, 'Dest', new Set(['dest/note.md']))).toMatch(/already exists/);
    expect(batchMoveProblem([entries[1], entries[3]], 'Dest', new Set())).toMatch(/twice/);
    expect(batchMoveProblem(top, 'Dest', new Set())).toBe('');
  });

  it('remaps descendants without touching similarly prefixed folders or local files', () => {
    const old = vaultPaths([note('open', 'Work/Notes/Note.md'), note('outside', 'Work/Notes-old/Note.md'), note('local', 'Work/Notes/Note.md', 'Files')]);
    const next = [note('moved', 'Archive/Notes/Note.md')];
    expect([...relocatedPaths(old, next, 'Work/Notes', 'Archive/Notes')]).toEqual([['open', 'moved']]);
    expect([...relocatedPaths(old, [], 'Work/Notes')]).toEqual([['open', undefined]]);
  });
});
