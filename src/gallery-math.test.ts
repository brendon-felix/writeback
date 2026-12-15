import { expect, it } from 'vitest';
import { galleryExcerpt } from './gallery-preview';

it('separates attached display math from the surrounding gallery prose', () => {
  const source = 'One line: $$x^2$$ after math.\n\n' +
    'Multiline: $$\n\\frac{a}{b} = c\n  $$ trailing prose.';
  expect(galleryExcerpt(source).map(({ kind, text }) => [kind, text])).toEqual([
    ['text', 'One line:'], ['math', 'x^2'], ['text', 'after math.'],
    ['text', 'Multiline:'], ['math', '\\frac{a}{b} = c'], ['text', 'trailing prose.'],
  ]);
});

it('keeps literal math delimiters in gallery code spans and reserves a standalone line for real math', () => {
  const source = 'Example `$$raw` and \\$$escaped\n$$\nx + y\n$$';
  expect(galleryExcerpt(source).filter(({ kind }) => kind === 'math')).toMatchObject([{ kind: 'math', text: 'x + y' }]);
  expect(galleryExcerpt(source)[0].text).toContain('$$raw');
});

it('strips Markdown quote markers from attached display math but keeps TeX operators', () => {
  const source = '> Inequality: $$\n> x > y\n> $$';
  expect(galleryExcerpt(source).filter(({ kind }) => kind === 'math').map(({ text }) => text)).toEqual(['x > y']);
});

it('can close successive text-first formulas on indented continuation lines', () => {
  const source = 'First: $$\nx\n  $$ second: $$\ny\n   $$ third: $$z$$';
  expect(galleryExcerpt(source).filter(({ kind }) => kind === 'math').map(({ text }) => text)).toEqual(['x', 'y', 'z']);
});
