// @vitest-environment jsdom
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
    { kind: 'text', text: 'Pack water and see the list.', gapBefore: true, inline: [
      { kind: 'text', text: 'Pack ' }, { kind: 'strong', text: 'water' }, { kind: 'text', text: ' and see ' },
      { kind: 'wiki-link', text: 'the list' }, { kind: 'text', text: '.' },
    ] },
    { kind: 'text', text: 'Reserve a room', task: 'x', list: expect.any(Number) },
    { kind: 'quote', text: 'Directions', inline: [{ kind: 'external-link', text: 'Directions' }] },
    { kind: 'text', text: 'The end.' },
  ]);
});

test('omits inline and block comments before choosing preview content', () => {
  const markdown = [
    '%%', '# Hidden heading', '![[private.png]]', '%%', '',
    '<!--', 'Hidden HTML block', '-->', '',
    '# Trip notes %% draft %%', '',
    'Pack %% hidden %% **water** and <!-- hidden --> snacks.', '',
    '![[Map.png]]',
  ].join('\n');
  expect(galleryExcerpt(markdown, 'Trip notes')).toEqual([
    { kind: 'text', text: 'Pack water and snacks.', inline: [
      { kind: 'text', text: 'Pack ' }, { kind: 'strong', text: 'water' }, { kind: 'text', text: ' and snacks.' },
    ] },
    { kind: 'image', text: 'Map.png', gapBefore: true, image: expect.objectContaining({ path: 'Map.png' }) },
  ]);
  expect(galleryExcerpt('%% hidden %%\n\n<!-- also hidden -->')).toEqual([]);
});

test('keeps literal comment markers in code and omits comments in table cells', () => {
  const markdown = [
    '`%% inline code %%`', '', '```html', '<!-- code -->', '```', '',
    '| Header |', '| --- |', '| Shown %% hidden %% |',
  ].join('\n');
  expect(galleryExcerpt(markdown)).toMatchObject([
    { kind: 'text', inline: [{ kind: 'code', text: '%% inline code %%' }] },
    { kind: 'code', text: '<!-- code -->' },
    { kind: 'table', rows: [[{ text: 'Header' }], [{ text: 'Shown' }]] },
  ]);
});

test.each(['# Trip notes ###', 'Trip notes\r\n==='])('skips frontmatter, a duplicate title (%s), and leading tag-only lines', title => {
  const markdown = ['---', 'tags: [secret]', '---', '#travel #planning/soon', '', title,
    '#weekend', '', 'Pack water #gear', '', '#later', '', '# Trip notes'].join('\r\n');
  expect(galleryExcerpt(markdown, 'Trip notes')).toEqual([
    { kind: 'text', text: 'Pack water #gear' },
    { kind: 'text', text: '#later', gapBefore: true },
    { kind: 'heading', text: 'Trip notes', gapBefore: true },
  ]);
});

test('only hides the first H1 on a case-sensitive match, and keeps other headings', () => {
  expect(galleryExcerpt('## Home\n\n# home\n\n# Home', 'Home').map(line => line.text)).toEqual(['Home', 'home', 'Home']);
  expect(galleryExcerpt('Intro\n\n# Home\n\n## Home\n\n# Home', 'Home').map(line => line.text)).toEqual(['Intro', 'Home', 'Home']);
  expect(galleryExcerpt('```md\n# Code\n```\n\n# Home\nBody', 'Home')).toEqual([
    { kind: 'code', language: 'md', text: '# Code' }, { kind: 'text', text: 'Body', gapBefore: true },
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
  expect(galleryExcerpt('Literal `$x$`.')).toEqual([{ kind: 'text', text: 'Literal $x$.', inline: [
    { kind: 'text', text: 'Literal ' }, { kind: 'code', text: '$x$' }, { kind: 'text', text: '.' },
  ] }]);
});

test('distinguishes web, Markdown, and wiki links without keeping link destinations', () => {
  const markdown = [
    '[[Plans#Next|the plan]], [**Map** `v2`](./Map.md#Review), [Site](https://example.test/a_(b)), [reference][Docs],',
    '<https://example.test/auto>, https://example.test/bare, and [unsafe](javascript:alert(1)).',
    '', '[Docs]: https://example.test/docs',
  ].join('\n');
  expect(galleryExcerpt(markdown)).toEqual([{
    kind: 'text', text: 'the plan, Map v2, Site, reference, https://example.test/auto, https://example.test/bare, and unsafe.',
    inline: [
      { kind: 'wiki-link', text: 'the plan' }, { kind: 'text', text: ', ' },
      { kind: 'markdown-link', text: 'Map v2', inline: [{ kind: 'strong', text: 'Map' }, { kind: 'text', text: ' ' }, { kind: 'code', text: 'v2' }] },
      { kind: 'text', text: ', ' }, { kind: 'external-link', text: 'Site' }, { kind: 'text', text: ', ' },
      { kind: 'external-link', text: 'reference' }, { kind: 'text', text: ', ' },
      { kind: 'external-link', text: 'https://example.test/auto' }, { kind: 'text', text: ', ' },
      { kind: 'external-link', text: 'https://example.test/bare' }, { kind: 'text', text: ', and unsafe.' },
    ],
  }]);
});

test('styles inline code in headings and links in table cells, and keeps code contents literal', () => {
  const markdown = ['## Use `` `ls` ``', '', '| Ref | Sample |', '| --- | --- |',
    '| [[Setup\\|steps]] | `[[not a link]]` |'].join('\n');
  expect(galleryExcerpt(markdown)).toMatchObject([
    { kind: 'heading', inline: [{ kind: 'text', text: 'Use ' }, { kind: 'code', text: '`ls`' }] },
    { kind: 'table', rows: [[{ text: 'Ref' }, { text: 'Sample' }], [
      { inline: [{ kind: 'wiki-link', text: 'steps' }] }, { inline: [{ kind: 'code', text: '[[not a link]]' }] },
    ]] },
  ]);
});

test('preserves nested inline styles and highlight colors without exposing delimiters', () => {
  expect(galleryExcerpt('> > **Bold and *italic***, ==🟢~~revised~~==, ==plain== and `==literal==`.')).toEqual([{
    kind: 'quote', text: 'Bold and italic, revised, plain and ==literal==.', inline: [
      { kind: 'strong', text: 'Bold and italic', inline: [{ kind: 'text', text: 'Bold and ' }, { kind: 'emphasis', text: 'italic' }] },
      { kind: 'text', text: ', ' },
      { kind: 'highlight', color: 'green', text: 'revised', inline: [{ kind: 'strike', text: 'revised' }] },
      { kind: 'text', text: ', ' }, { kind: 'highlight', text: 'plain' }, { kind: 'text', text: ' and ' },
      { kind: 'code', text: '==literal==' }, { kind: 'text', text: '.' },
    ],
  }]);
  expect(galleryExcerpt('## ==Heading==\n\n| Label |\n| --- |\n| **==cell==** |')).toMatchObject([
    { kind: 'heading', inline: [{ kind: 'highlight', text: 'Heading' }] },
    { kind: 'table', rows: [[{ text: 'Label' }], [{ inline: [{ kind: 'strong', text: 'cell', inline: [{ kind: 'highlight', text: 'cell' }] }] }]] },
  ]);
});

test('recognizes all Obsidian highlight colors and leaves unrelated emoji as text', () => {
  expect(galleryExcerpt('==plain== ==🔴red== ==🟧orange== ==🟡yellow== ==🟩green== ==🔵blue== ==🟪purple== ==🍎apple==')[0]).toMatchObject({
    inline: [
      { kind: 'highlight', text: 'plain' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'red', text: 'red' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'orange', text: 'orange' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'yellow', text: 'yellow' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'green', text: 'green' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'blue', text: 'blue' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', color: 'purple', text: 'purple' }, { kind: 'text', text: ' ' },
      { kind: 'highlight', text: '🍎apple' },
    ],
  });
});

test('keeps task status separate from its formatted label, including nested and ordered tasks', () => {
  expect(galleryExcerpt('- [ ] First\n  - [X] **Nested**\n\n> 1. [/] In progress\n\n- [z] Not a task')).toEqual([
    { kind: 'text', text: 'First', task: ' ', list: expect.any(Number) },
    { kind: 'text', text: 'Nested', task: 'x', list: expect.any(Number), inline: [{ kind: 'strong', text: 'Nested' }] },
    { kind: 'quote', text: 'In progress', task: '/', list: expect.any(Number), gapBefore: true },
    { kind: 'text', text: '• [z] Not a task', list: expect.any(Number), gapBefore: true },
  ]);
});

test('adds a gap only across blank lines, including around rich blocks', () => {
  const markdown = ['# Heading', 'First line', 'still first paragraph', '  \t', 'Second paragraph',
    '- One', '- Two', '', '```sh', '  echo hi', '```'].join('\r\n');
  expect(galleryExcerpt(markdown)).toEqual([
    { kind: 'heading', text: 'Heading' },
    { kind: 'text', text: 'First line still first paragraph' },
    { kind: 'text', text: 'Second paragraph', gapBefore: true },
    { kind: 'text', text: '• One', list: expect.any(Number) },
    { kind: 'text', text: '• Two', list: expect.any(Number) },
    { kind: 'code', text: '  echo hi', language: 'sh', gapBefore: true },
  ]);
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

test('keeps whole lists through the six-block excerpt limit', () => {
  const intro = Array.from({ length: 4 }, (_, i) => `Paragraph ${i}`).join('\n\n');
  const list = ['- One', '  - [x] Nested task', '- Three', '- Four', '- Five', '- Last'].join('\n');
  const lines = galleryExcerpt(`${intro}\n\n## Checklist\n\n${list}\n\nClosing prose.`);
  expect(lines.map(line => line.text)).toEqual([
    'Paragraph 0', 'Paragraph 1', 'Paragraph 2', 'Paragraph 3', 'Checklist', '• One', 'Nested task', '• Three', '• Four', '• Five', '• Last',
  ]);
  expect(lines.slice(5).every(line => line.list !== undefined && line.list === lines[5].list && !line.listIncomplete)).toBe(true);
  const separate = galleryExcerpt('> 1. One\n> 2. Two\n\n- Three');
  expect(separate[0].list).toBeDefined();
  expect(separate[0].list).toBe(separate[1].list);
  expect(separate[2].list).not.toBe(separate[0].list);
});

test('reads callouts as Live Preview does', () => {
  const lines = galleryExcerpt([
    'Intro', '', '> [!faq]+ Custom **title**', '> First line', '>', '> - [x] Done', '>', '> > [!done]', '> > Inner', '>',
    '> ```js', '> const a = 1;', '> const b = 2;', '> ```', '>', '> | A | B |', '> | - | - |', '> | 1 | 2 |', '', 'After',
  ].join('\n'));
  expect(lines.map(line => [line.kind, line.text, line.callout?.kind, line.callout?.parents.join(), line.callout?.head, line.callout?.end])).toEqual([
    ['text', 'Intro', undefined, undefined, undefined, undefined],
    ['text', 'Custom title', 'question', '', true, false],
    ['text', 'First line', 'question', '', false, false],
    ['text', 'Done', 'question', '', false, false],
    ['text', 'Done', 'success', 'question', true, false],
    ['text', 'Inner', 'success', 'question', false, true],
    ['code', 'const a = 1;\nconst b = 2;', 'question', '', false, false],
    ['table', 'A B\n1 2', 'question', '', false, true],
    ['text', 'After', undefined, undefined, undefined, undefined],
  ]);
  expect(lines[1].callout?.fold).toBe('open');
  expect(lines[3]).toMatchObject({ task: 'x', gapBefore: true, callout: { gapAfter: true } });
  expect(new Set(lines.slice(1, 8).map(line => line.list)).size).toBe(1);
});

test('hides the body of collapsed callouts, including images', () => {
  const lines = galleryExcerpt('> [!tip]-\n> Secret\n> ![[Hidden.png]]\n> > [!bug] Nested\n\n![[Shown.png]]\n\n> [!custom-type]\n\n> Plain quote');
  expect(lines.map(line => [line.kind, line.text])).toEqual([['text', 'Tip'], ['image', 'Shown.png'], ['text', 'Custom Type'], ['quote', 'Plain quote']]);
  expect(lines[0].callout).toMatchObject({ fold: 'closed', head: true, end: true });
  expect(lines[2].callout).toMatchObject({ kind: 'note', head: true, end: true });
});

test('keeps HTML for rendering and drops tags that show nothing', () => {
  const lines = galleryExcerpt([
    '<div align="center">', '', '# Heading', '', '</div>', '', 'A <u>line</u> one<br>two, `<b>code</b>` and Vec<String>.', '',
    '<table><tr><td>One</td><td>Two</td></tr></table>', '', '<script>alert(1)</script>', '', '> [!tip]', '> <p>Quoted', '> &amp; safe</p>',
  ].join('\n'));
  expect(lines.map(line => [line.kind, line.text])).toEqual([
    ['heading', 'Heading'], ['text', 'A line one two, <b>code</b> and Vec<String>.'], ['html', 'One Two'], ['text', 'Tip'], ['html', 'Quoted & safe'],
  ]);
  expect(lines[1]).toMatchObject({ inline: [{ kind: 'text' }, { kind: 'html', html: '<u>line</u>' }, { kind: 'text' }, { kind: 'html', html: '<br>' }, { kind: 'text' }, { kind: 'code' }, { kind: 'text' }] });
  expect(lines[4]).toMatchObject({ html: '<p>Quoted\n&amp; safe</p>', callout: { kind: 'tip', end: true } });
});

test('marks a bounded list as incomplete instead of claiming the last row is the end', () => {
  const many = galleryExcerpt(Array.from({ length: 100 }, (_, i) => `- Item ${i}`).join('\n'));
  expect(many.length).toBeLessThan(100);
  expect(many.at(-1)).toMatchObject({ list: 0, listIncomplete: true });
  const wide = galleryExcerpt(`- First\n- ${'very long label '.repeat(400)}`);
  expect(wide.at(-1)).toMatchObject({ list: 0, listIncomplete: true });
});

test('keeps the complete opening paragraph after an image for visual fitting', () => {
  const first = 'An opening sentence with a description of the image. '.repeat(5).trim();
  expect(galleryExcerpt(`![[Map.png]]\n\n${first}\nThe paragraph continues here.\n\nNext paragraph.`).map(line => line.text))
    .toEqual(['Map.png', `${first} The paragraph continues here.`, 'Next paragraph.']);
});
