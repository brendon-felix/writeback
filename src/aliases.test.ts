// @vitest-environment jsdom
import { CompletionContext } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { aliasChoices, aliasesIn, linkWithAlias, wikilinkCompletion } from './aliases';
import { newEditorState } from './editor';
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

  it('offers suggestions only in a regular unfinished wikilink', async () => {
    const completion = wikilinkCompletion(async () => [{ note: ai, alias: 'AI' }], () => '[[Artificial Intelligence|AI]]');
    const context = (doc: string, at = doc.length) => new CompletionContext(newEditorState(doc, {anchor: at, head: at}, false, false, {onUpdate() {}, follow() {}}), at, false);
    expect(await completion(context('text [[AI'))).toMatchObject({from: 5, to: 9, options: [{label: 'AI', detail: '↪ Technology/Artificial Intelligence.md'}]});
    for (const [text, at] of [['`[[AI`', 5], ['![[AI', 5], ['[[AI|label]]', 4], ['---\ntitle: "[[AI"\n---', 16]]) {
      expect(await completion(context(String(text), Number(at)))).toBeNull();
    }
    const state = EditorState.create({doc: '[[AI', extensions: [EditorState.readOnly.of(true)]});
    expect(await completion(new CompletionContext(state, 4, false))).toBeNull();
  });
});
