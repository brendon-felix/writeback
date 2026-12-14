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

test.each(['# Trip notes ###', 'Trip notes\r\n==='])('skips frontmatter, a duplicate title (%s), and leading tag-only lines', title => {
  const markdown = ['---', 'tags: [secret]', '---', '#travel #planning/soon', '', title,
    '#weekend', '', 'Pack water #gear', '', '#later', '', '# Trip notes'].join('\r\n');
  expect(galleryExcerpt(markdown, 'Trip notes')).toEqual([
    { kind: 'text', text: 'Pack water #gear' },
    { kind: 'text', text: '#later' },
    { kind: 'heading', text: 'Trip notes' },
  ]);
});

test('only hides the first H1 on a case-sensitive match, and keeps other headings', () => {
  expect(galleryExcerpt('## Home\n\n# home\n\n# Home', 'Home').map(line => line.text)).toEqual(['Home', 'home', 'Home']);
  expect(galleryExcerpt('Intro\n\n# Home\n\n## Home\n\n# Home', 'Home').map(line => line.text)).toEqual(['Intro', 'Home', 'Home']);
  expect(galleryExcerpt('```md\n# Code\n```\n\n# Home\nBody', 'Home').map(line => line.text)).toEqual(['Body']);
  expect(galleryExcerpt('# Different title\n#top-tag\nBody', 'Home').map(line => line.text)).toEqual(['Different title', 'Body']);
});

test('finds the first local image while ignoring external images and examples in code', () => {
  const markdown = ['```md', '![[example.png]]', '```', '![Remote](https://example.test/remote.png)',
    '![[Assets/Map.svg|Map|640x480]]', 'The trail starts here.', '![[Later.png]]'].join('\n');
  const lines = galleryExcerpt(markdown);
  expect(lines.filter(line => line.kind === 'image')).toMatchObject([
    { image: { path: 'Assets/Map.svg', label: 'Map', mime: 'image/svg+xml', wiki: true } },
  ]);
  expect(lines.map(line => line.text)).toContain('The trail starts here.');
  expect(galleryExcerpt('![Site plan](Assets/Site%20plan.png "Plan")')[0]).toMatchObject({
    kind: 'image', image: { path: 'Assets/Site plan.png', wiki: false },
  });
});

test('bounds both wide and tall excerpts, and returns no lines for an empty note', () => {
  expect(galleryExcerpt('\n---\n\n')).toEqual([]);
  expect(galleryExcerpt(Array.from({ length: 10 }, () => 'a'.repeat(220)).join('\n'))).toEqual(
    Array.from({ length: 6 }, () => ({ kind: 'text', text: `${'a'.repeat(199)}…` })),
  );
});
