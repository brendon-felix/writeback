// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { matchRanges, previewMatches, rangeParts, searchPatterns } from './search-highlight';
import { literalQuery, readSearchSort } from './search-options';

const matched = (text: string, kind: 'text' | 'regex' | 'tag', term: string, matchCase = false) =>
  matchRanges(text, searchPatterns([{ kind, text: term, matchCase }])).map(({ from, to }) => text.slice(from, to));

it('finds literal, regular expression and tag matches in previews', () => {
  expect(matched('Needle needles', 'text', 'needle')).toEqual(['Needle', 'needle']);
  expect(matched('Needle needles', 'text', 'needle', true)).toEqual(['needle']);
  expect(matched('É[1] a-b/c', 'text', 'é[1]')).toEqual(['É[1]']);
  expect(matched('É[1] a-b/c', 'text', 'a-b/c')).toEqual(['a-b/c']);
  expect(matched('2025-01-02', 'regex', '\\d+')).toEqual(['2025', '01', '02']);
  expect(matched('text', 'regex', '(?i)x*')).toEqual([]);
  expect(matched('#Inbox/To-read. #inboxes #inbox', 'tag', 'inbox')).toEqual(['#Inbox/To-read', '#inbox']);
});

it('splits text at ranges without losing any of it', () => {
  const parts = rangeParts('🪴 one two', [[3, 6], [4, 5], [90, 99]]);
  expect(parts).toEqual([{ text: '🪴 ', match: false }, { text: 'one', match: true }, { text: ' two', match: false }]);
});

it('finds preview matches across inline formatting but not across blocks', () => {
  const root = document.createElement('div');
  root.innerHTML = '<div class="note-preview"><span class="note-preview-content"><span>nee<strong>dle</strong> x</span><span>nee</span><span>dle</span></span></div><p>needle</p>';
  expect(previewMatches(root, searchPatterns([{ kind: 'text', text: 'needle', matchCase: false }])).map(String)).toEqual(['needle']);
});

it('quotes selected text that would otherwise be parsed as a query', () => {
  expect(['word', 'two words', 'a "b"', 'OR', 'tag:x'].map(literalQuery)).toEqual(['word', '"two words"', '"a \\"b\\""', '"OR"', '"tag:x"']);
  expect(readSearchSort('created-asc')).toBe('created-asc');
  expect(readSearchSort('other')).toBe('relevance');
});
