import { describe, expect, it } from 'vitest';
import { fileKind, filterEntries, splitPath } from './file-picker';

const entry = (name: string, folder = false) => ({ name, folder, supported: true });

describe('Open File paths', () => {
  it('lists the typed folder and filters by the last segment', () => {
    expect(splitPath('')).toEqual({ folder: '', filter: '' });
    expect(splitPath('Topics/de')).toEqual({ folder: 'Topics/', filter: 'de' });
    expect(splitPath('~/')).toEqual({ folder: '~/', filter: '' });
    expect(splitPath('/etc')).toEqual({ folder: '/', filter: 'etc' });
    expect(splitPath('a\\b')).toEqual({ folder: '', filter: 'a\\b' });
    expect(splitPath('a\\b', true)).toEqual({ folder: 'a\\', filter: 'b' });
  });

  it('treats a bare ~ or .. as a folder', () => {
    expect(splitPath('~')).toEqual({ folder: '~/', filter: '' });
    expect(splitPath('../..')).toEqual({ folder: '../../', filter: '' });
    expect(splitPath('notes/~')).toEqual({ folder: 'notes/', filter: '~' });
  });
});

it('ranks exact, prefix, substring, then scattered matches', () => {
  const entries = [entry('.delta', true), entry('desktop', true), entry('DE'), entry('README.md'), entry('src')];
  const found = filterEntries(entries, 'de');
  expect(found.map(item => item.name)).toEqual(['DE', 'desktop', '.delta', 'README.md']);
  expect([...found[2].matches]).toEqual([1, 2]);
  expect([...found[3].matches]).toEqual([3, 5]);
  expect(filterEntries(entries, '')).toHaveLength(5);
});

it('chooses icons by type', () => {
  expect(fileKind(entry('photos.png', true))).toBe('folder');
  expect(['a.md', 'a.rs', 'a.PNG', 'a.nu', 'a.json', 'LICENSE', 'a.bin'].map(name => fileKind(entry(name))))
    .toEqual(['markdown', 'code', 'image', 'shell', 'data', 'text', 'other']);
});
