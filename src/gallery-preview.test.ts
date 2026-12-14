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
  expect(galleryExcerpt('```md\n# Code\n```\n\n# Home\nBody', 'Home')).toEqual([
    { kind: 'code', language: 'md', text: '# Code' }, { kind: 'text', text: 'Body' },
  ]);
  expect(galleryExcerpt('# Different title\n#top-tag\nBody', 'Home').map(line => line.text)).toEqual(['Different title', 'Body']);
});

test('finds the first local image while ignoring external images and examples in code', () => {
  const markdown = ['```md', '![[example.png]]', '```', '![Remote](https://example.test/remote.png)',
    '![[Assets/Map.svg|Map|640x480]]', 'The trail starts here.', '', '![[Later.png]]'].join('\n');
  const lines = galleryExcerpt(markdown);
  expect(lines.filter(line => line.kind === 'image')).toMatchObject([
    { image: { path: 'Assets/Map.svg', label: 'Map', mime: 'image/svg+xml', wiki: true } },
  ]);
  expect(lines.map(line => line.text)).toContain('The trail starts here.');
  expect(galleryExcerpt('![Site plan](Assets/Site%20plan.png "Plan")')[0]).toMatchObject({
    kind: 'image', image: { path: 'Assets/Site plan.png', wiki: false },
  });
});

test('preserves ordered table, LaTeX, and code previews without running embedded commands', () => {
  const markdown = [
    'Distance is $x^2$.', '', '| Item | Amount |', '| --- | ---: |', '| Water | $2^2$ |', '',
    '$$', '\\frac{1}{2}', '$$', '', '```js', '  const a = 1;', '  // intact', '```', '', '```query', 'do not run', '```', '', 'End.',
  ].join('\n');
  expect(galleryExcerpt(markdown)).toMatchObject([
    { kind: 'text', inline: [{ kind: 'text', text: 'Distance is ' }, { kind: 'math', text: 'x^2' }, { kind: 'text', text: '.' }] },
    { kind: 'table', alignments: ['', 'right'], rows: [[{ text: 'Item' }, { text: 'Amount' }],
      [{ text: 'Water' }, { inline: [{ kind: 'math', text: '2^2' }] }]] },
    { kind: 'math', text: '\\frac{1}{2}' },
    { kind: 'code', language: 'js', text: '  const a = 1;\n  // intact' },
    { kind: 'text', text: 'End.' },
  ]);
  expect(galleryExcerpt('Literal `$x$`.')).toEqual([{ kind: 'text', text: 'Literal $x$.' }]);
});

test('limits the number of visible table rows, columns, and code lines', () => {
  const table = ['a|b|c|d|e', '-|-|-|-|-', ...Array(5).fill('1|2|3|4|5')].join('\n');
  const excerpt = galleryExcerpt(`${table}\n\n\`\`\`custom\n1\n2\n3\n4\n5\n\`\`\``);
  expect(excerpt[0]).toMatchObject({ kind: 'table', alignments: ['', '', '', ''] });
  if (excerpt[0].kind !== 'table') throw new Error('Expected table');
  expect(excerpt[0].rows.map(row => row.length)).toEqual([4, 4, 4, 4]);
  expect(excerpt[1]).toMatchObject({ kind: 'code', language: 'custom', text: '1\n2\n3\n4\n…' });
});

test('bounds both wide and tall excerpts, and returns no lines for an empty note', () => {
  expect(galleryExcerpt('\n---\n\n')).toEqual([]);
  expect(galleryExcerpt(Array.from({ length: 10 }, (_, i) => `Paragraph ${i}`).join('\n\n'))).toHaveLength(6);
  expect(galleryExcerpt('a'.repeat(4000))).toEqual([{ kind: 'text', text: 'a'.repeat(3600) }]);
});

test.each(['## Next section', 'Next section\n------------'])('does not strand a heading at the block limit (%s)', heading => {
  const intro = Array.from({ length: 5 }, (_, i) => `Paragraph ${i}`).join('\n\n');
  expect(galleryExcerpt(`${intro}\n\n${heading}\n\nIts body.`)).toHaveLength(5);
  expect(galleryExcerpt(`${intro}\n\n${heading}`).at(-1)).toMatchObject({ kind: 'heading', text: 'Next section' });
});

test('keeps the complete opening paragraph after an image for visual fitting', () => {
  const first = 'An opening sentence with a description of the image. '.repeat(5).trim();
  expect(galleryExcerpt(`![[Map.png]]\n\n${first}\nThe paragraph continues here.\n\nNext paragraph.`).map(line => line.text))
    .toEqual(['Map.png', `${first} The paragraph continues here.`, 'Next paragraph.']);
});
