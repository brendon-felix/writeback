import { expect, test } from 'vitest';
import { galleryExcerpt } from './gallery-preview';

test('pulls readable lines from the note rather than metadata or active embeds', () => {
  const markdown = [
    '---', 'tags: [secret]', '---', '# Trip notes', '',
    'Pack **water** and see [[Packing list|the list]].', '- [x] Reserve a room',
    '> [Directions](https://example.test)', '```query', 'not shown', '```',
    'The end.',
  ].join('\n');
  expect(galleryExcerpt(markdown)).toEqual([
    { kind: 'heading', text: 'Trip notes' },
    { kind: 'text', text: 'Pack water and see the list.' },
    { kind: 'text', text: '☑ Reserve a room' },
    { kind: 'quote', text: 'Directions' },
    { kind: 'text', text: 'The end.' },
  ]);
});

test('bounds both wide and tall excerpts, and returns no lines for an empty note', () => {
  expect(galleryExcerpt('\n---\n\n')).toEqual([]);
  expect(galleryExcerpt(Array.from({ length: 10 }, () => 'a'.repeat(220)).join('\n'))).toEqual(
    Array.from({ length: 6 }, () => ({ kind: 'text', text: `${'a'.repeat(199)}…` })),
  );
});
