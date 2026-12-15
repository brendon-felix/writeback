import { describe, expect, it } from 'vitest';
import { namedAttachment } from './attachment-names';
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
