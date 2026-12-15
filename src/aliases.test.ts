import { describe, expect, it } from 'vitest';
import { aliasChoices, aliasesIn, linkWithAlias } from './aliases';
import type { NoteSummary } from './native';
import { wikiResolver } from './wiki-links';

const note = (id: string, title: string, path: string): NoteSummary => ({id, title, path, group: 'Workspace', modifiedMs: 0});
const ai = note('vault-ai', 'Artificial Intelligence', 'Technology/Artificial Intelligence.md');
const same = note('vault-same', 'Artificial Intelligence', 'History/Artificial Intelligence.md');
const source = note('vault-source', 'Source', 'History/Source.md');

describe('note aliases', () => {
  it('reads block, flow and JSON lists, even with comments, but not strings or malformed values', () => {
    expect(aliasesIn('---\naliases:\n  - AI # acronym\n  - IA\n  - AI\n  - 42\n  - "a|b"\n---\n')).toEqual(['AI', 'IA']);
    expect(aliasesIn('---\n{"aliases":["人工知能"]}\n---\n')).toEqual(['人工知能']);
    expect(aliasesIn('---\naliases: AI\n---\n')).toEqual([]);
    expect(aliasesIn('# Heading\n\naliases: [AI]')).toEqual([]);
  });

  it('offers independently selectable duplicate aliases and inserts a real, unambiguous target', () => {
    const notes = [ai, same, source];
    const labels = new Map([[ai.id, ['AI', 'AIX']], [same.id, ['AI']]]);
    expect(aliasChoices(notes, labels, 'ai', true).map(row => [row.note.id, row.alias])).toEqual([[ai.id, 'AI'], [same.id, 'AI'], [ai.id, 'AIX']]);
    expect(aliasChoices(notes, labels, 'ai', false).map(row => row.note.id)).toEqual([ai.id, same.id]);
    const resolve = wikiResolver(notes, true);
    expect(resolve('AI', source.id)).toBeUndefined();
    expect(linkWithAlias(ai, 'Ai', source.id, resolve)).toBe('[[Technology/Artificial Intelligence|Ai]]');
    expect(linkWithAlias(same, 'AI', source.id, resolve)).toBe('[[History/Artificial Intelligence|AI]]');
    expect(linkWithAlias(ai, 'not|a label', source.id, resolve)).toBeUndefined();
  });
});
