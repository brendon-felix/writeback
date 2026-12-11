// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { attachmentSpec } from './attachment-preview';
import { canvasPreview } from './canvas-preview';
import { diagramNoteLinks, embeddedQuery, queryTerms } from './fenced-embeds';
import type { NoteHit } from './native';

const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).buffer;

describe('document and media embeds', () => {
  it('parses PDF page and height independently and rejects URL attachments', () => {
    expect(attachmentSpec('Assets/Book.pdf#height=400&page=3', '')).toMatchObject({ kind: 'pdf', page: 3, height: 400, label: 'Book.pdf', path: 'Assets/Book.pdf' });
    expect(attachmentSpec('Book.pdf#page=0&height=-1', '')).toMatchObject({ page: 1, height: 420 });
    expect(attachmentSpec('https://example.test/Book.pdf', '')).toBeUndefined();
    expect(attachmentSpec('Excerpt.ogg', '')).toMatchObject({ kind: 'audio', mime: 'audio/ogg' });
    expect(attachmentSpec('Sample.mp4', '')).toMatchObject({ kind: 'video', mime: 'video/mp4' });
  });

  it('renders only Canvas geometry and validates the input', () => {
    const node = { id: 'a', type: 'file', x: -40, y: -70, height: 90, width: 130, file: '<iframe>' };
    const output = canvasPreview(document, bytes({ nodes: [node, { ...node, id: 'b', x: 120 }], edges: [{ fromNode: 'a', toNode: 'b', fromSide: 'right', toSide: 'left' }] }));
    expect(output.querySelector('svg')?.getAttribute('viewBox')).toBe('-52 -82 314 114');
    expect(output.querySelectorAll('rect')).toHaveLength(2);
    expect(output.querySelector('line')?.getAttribute('x1')).toBe('90');
    expect(output.innerHTML).not.toContain('iframe');
    expect(() => canvasPreview(document, bytes({ nodes: [node, node] }))).toThrow('Invalid canvas node');
    expect(canvasPreview(document, bytes({})).textContent).toBe('Empty canvas.');
  });
});

describe('diagram and query fences', () => {
  it('parses quoted phrases, AND, and OR; rejects unsupported advanced operators', async () => {
    expect(queryTerms('red "annual plan" OR blue')).toEqual([['red', 'annual plan'], ['blue']]);
    expect(queryTerms('tag:#Inbox/To-read "annual plan"')).toEqual([['tag:#Inbox/To-read', 'annual plan']]);
    for (const bad of ['one OR', 'file:note', '-note', '"unfinished']) expect(() => queryTerms(bad)).toThrow();
    const hit = (id: string): NoteHit => ({ id, title: id, group: 'Workspace', snippet: 'result', line: 1, column: 0 });
    const catalog: Record<string, NoteHit[]> = { red: [hit('a'), hit('b')], 'annual plan': [hit('b')], blue: [hit('c'), hit('b')] };
    const result = await embeddedQuery('red "annual plan" OR blue', async term => ({ hits: catalog[term], truncated: false }));
    expect(result.hits.map(item => item.id)).toEqual(['b', 'c']);
  });

  it('only exposes explicit internal-link class nodes as diagram links', () => {
    expect(diagramNoteLinks('flowchart LR\n A --> B; class A,B internal-link; class B internal-link\n click C callback')).toEqual(['A', 'B']);
  });
});
