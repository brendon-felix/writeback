import { describe, expect, it } from 'vitest';
import { downloadDestination, downloadFolderKind, newVaultFolderName, onboardingError, SyncOnboardingError } from './sync-onboarding';

describe('download destination', () => {
  it('only uses a new folder when the adapter cannot download into an existing folder', () => {
    expect(downloadFolderKind('existing')).toBe('existing');
    expect(downloadFolderKind('new', true)).toBe('new');
    const kind = downloadFolderKind('existing', false);
    expect(downloadDestination(kind, '/vaults', '')).toBeUndefined();
    expect(downloadDestination(kind, '/vaults', 'My notes')).toEqual({ kind: 'new', parent: '/vaults', name: 'My notes' });
  });

  it('distinguishes existing folders from a parent plus new name without constructing platform-specific paths', () => {
    expect(downloadDestination('existing', 'C:\\Vaults\\Empty', 'Ignored')).toEqual({ kind: 'existing', path: 'C:\\Vaults\\Empty' });
    expect(downloadDestination('new', '/vaults', '  My notes  ')).toEqual({ kind: 'new', parent: '/vaults', name: 'My notes' });
    expect(downloadDestination('new', '', 'A vault')).toBeUndefined();
    expect(downloadDestination('existing', ' ', '')).toBeUndefined();
  });

  it.each([' ', '.', '..', '../Elsewhere', 'sub/folder', 'sub\\folder', 'C:folder', '\u0000', 'CON', 'NUL.txt', 'A folder.'])('rejects unsafe folder name %j', name => {
    expect(newVaultFolderName(name)).toBeUndefined();
    expect(downloadDestination('new', '/vaults', name)).toBeUndefined();
  });

  it('accepts ordinary and Unicode folder names', () => {
    expect(newVaultFolderName(' Notes.2026 ')).toBe('Notes.2026');
    expect(newVaultFolderName('今日のノート')).toBe('今日のノート');
  });
});

it('displays only explicitly designated safe adapter errors', () => {
  expect(onboardingError(new SyncOnboardingError('Choose an empty folder.'), 'Try again.')).toBe('Choose an empty folder.');
  expect(onboardingError(new Error('Internal transport details'), 'Try again.')).toBe('Try again.');
  expect(onboardingError('raw native error', 'Try again.')).toBe('Try again.');
});
