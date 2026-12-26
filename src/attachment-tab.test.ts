import { describe, expect, it } from 'vitest';
import { namedAttachment } from './attachment-names';
import { wikiResolver } from './wiki-links';
import { attachmentResolver, attachmentTab, catalogFiles } from './attachment-tab';

describe('attachment names', () => {
  it('keeps the original type, including dotted stems, without duplicating extensions', () => {
    expect(namedAttachment('Quarter 2', 'report.pdf')).toEqual({ name: 'Quarter 2.pdf' });
    expect(namedAttachment('Quarter 2.PDF', 'report.pdf')).toEqual({ name: 'Quarter 2.pdf' });
    expect(namedAttachment('Quarter 2.v2', 'report.pdf')).toEqual({ name: 'Quarter 2.v2.pdf' });
    expect(namedAttachment('Another.png', 'report.pdf')).toHaveProperty('error');
  });
  it('rejects invalid filenames rather than creating a different file', () => {
    for (const input of ['.pdf', '../report', 'folder/file', 'nul', 'broken:name', `a\u0000b`, 'a'.repeat(211)]) {
      expect(namedAttachment(input, 'report.pdf')).toHaveProperty('error');
    }
  });
});

describe('attachment navigation', () => {
  const get = attachmentResolver(catalogFiles({ folders: [], notes: [], attachments: ['Assets/Chart #1.png', 'Assets/Report.pdf', 'Other/Report.pdf', 'Assets/Unique.gif'] }));
  it('resolves vault and note-relative paths before unique wiki basenames', () => {
    expect(get('Report.pdf', 'Assets/Index.md', true)?.path).toBe('Assets/Report.pdf');
    expect(get('/Assets/Report.pdf', 'Other/Index.md', true)?.path).toBe('Assets/Report.pdf');
    expect(get('../Assets/Report.pdf', 'Other/Index.md', false)?.path).toBe('Assets/Report.pdf');
    expect(get('Report.pdf', 'Index.md', true)).toBeUndefined();
    expect(get('Unique.gif', 'Index.md', true)?.path).toBe('Assets/Unique.gif');
    expect(get('Unique.gif', 'Index.md', false)).toBeUndefined();
    expect(get('../../Private.png', 'Assets/Index.md', false)).toBeUndefined();
  });
  it('prefers the copy nearest the note when names repeat, as in a vault inside another', () => {
    const paths = ['Main/Files/Soup.png', 'Projects/Test/Files/Soup.png'];
    const find = attachmentResolver(catalogFiles({ folders: [], notes: [], attachments: paths }));
    const main = 'Main/Cook/Soup.md';
    for (const target of ['Soup.png', '/Soup.png', 'Files/Soup.png', '/Files/Soup.png']) expect(find(target, main, true)?.path).toBe(paths[0]);
    expect(find('Files/Soup.png', main, false)?.path).toBe(paths[0]);
    expect(find('Soup.png', 'Projects/Test/a.md', true)?.path).toBe(paths[1]);
    expect(find('Soup.png', 'Other/a.md', true)).toBeUndefined();
    expect(find('Soup.png', main, false)).toBeUndefined();
    const notes = ['Main/Notes/Tea.md', 'Projects/Test/Tea.md', main].map(path => ({ id: path, path, title: path, group: 'Workspace' as const, modifiedMs: 0 }));
    const wiki = wikiResolver(notes, true);
    expect(wiki('Tea', main)).toBe('Main/Notes/Tea.md');
    expect(wiki('Notes/Tea', main)).toBe('Main/Notes/Tea.md');
    expect(wiki('/Tea', main)).toBeUndefined();
  });
  it('lists arbitrary files and oversized attachments once without advertising previews', () => {
    const files = catalogFiles({ folders: [], notes: [], attachments: ['Big.pdf', 'Small.pdf'], files: ['Big.pdf', 'Data.bin'],
      attachmentTimes: { 'Data.bin': { modifiedMs: 4 } } });
    expect(files.map(file => [file.path, file.generic])).toEqual([['Small.pdf', undefined], ['Big.pdf', true], ['Data.bin', true]]);
    expect(attachmentResolver(files)('/Data.bin', 'Index.md', true)).toMatchObject({ id: 'attachment:Data.bin', modifiedMs: 4 });
  });
  it('treats a literal fragment character in a filename as part of the path', () => {
    expect(attachmentTab('Assets/Chart #1.png')).toEqual({ kind: 'image', mime: 'image/png' });
    expect(get('/Assets/Chart #1.png', 'Index.md', false)?.path).toBe('Assets/Chart #1.png');
  });
});
