// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { destinationFolder, readFileLocations, storeFileLocations, templateFolder, type FileLocation } from './file-locations';

afterEach(() => localStorage.clear());

const currentPath = 'Projects/Study/Note.md';
const root: FileLocation = { mode: 'root', path: '' };

describe('file destinations', () => {
  it('resolves root, current folder, vault-relative folder and note-relative subfolder', () => {
    expect(destinationFolder(root, currentPath)).toBe('');
    expect(destinationFolder({ mode: 'current', path: 'Ignored' }, currentPath)).toBe('Projects/Study');
    expect(destinationFolder({ mode: 'specified', path: ' Inbox/Today/ ' }, currentPath)).toBe('Inbox/Today');
    expect(destinationFolder({ mode: 'subfolder', path: 'Central', subfolder: 'Media/Images' }, currentPath)).toBe('Projects/Study/Media/Images');
  });

  it('has predictable fallbacks without an active vault note or a configured path', () => {
    expect(destinationFolder({ mode: 'current', path: '' })).toBe('');
    expect(destinationFolder({ mode: 'specified', path: '' }, currentPath)).toBe('');
    expect(destinationFolder({ mode: 'subfolder', path: '' }, currentPath)).toBe('Projects/Study');
    expect(destinationFolder({ mode: 'subfolder', path: '', subfolder: 'Media' }, 'Root.md')).toBe('Media');
  });

  it('retains invalid components for native validation rather than redirecting to a different folder', () => {
    expect(destinationFolder({ mode: 'specified', path: '/Outside/' })).toBe('/Outside');
    expect(destinationFolder({ mode: 'subfolder', path: '', subfolder: '../Outside' }, currentPath)).toBe('Projects/Study/../Outside');
  });

  it('persists independent, per-vault settings and handles malformed data', () => {
    const locations = { notes: { mode: 'current' as const, path: 'Inbox' }, attachments: { mode: 'subfolder' as const, path: 'Central', subfolder: 'Media' }, trash: 'vault' as const, archiveFolder: 'Archive/Processed', templateFolder: 'Boards/Templates' };
    storeFileLocations('vault-a', locations);
    expect(readFileLocations('vault-a')).toEqual(locations);
    expect(readFileLocations('vault-b')).toEqual({ notes: root, attachments: root, trash: 'system', archiveFolder: '', templateFolder: '' });
    localStorage.setItem('vault-b.file-locations', '{garbled');
    expect(readFileLocations('vault-b')).toEqual({ notes: root, attachments: root, trash: 'system', archiveFolder: '', templateFolder: '' });
    localStorage.setItem('vault-b.file-locations', JSON.stringify({ notes: { mode: 'subfolder', path: 3 }, trash: 'permanent', archiveFolder: 42 }));
    expect(readFileLocations('vault-b')).toEqual({ notes: root, attachments: root, trash: 'system', archiveFolder: '', templateFolder: '' });
  });

  it('keeps whiteboard templates in one folder, with a default', () => {
    const locations = readFileLocations('vault-a');
    expect(templateFolder(locations)).toBe('Templates');
    expect(templateFolder({ ...locations, templateFolder: ' Boards/Templates/ ' })).toBe('Boards/Templates');
  });
});
