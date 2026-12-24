import { invoke } from '@tauri-apps/api/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { encryptedSyncNative } from './encrypted-sync-native';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
const native = vi.mocked(invoke);
const root = '/pilot/current';

beforeEach(() => native.mockReset());

it('requires explicit native support', async () => {
  native.mockResolvedValueOnce('true').mockRejectedValueOnce('missing command').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  expect(await encryptedSyncNative.supported()).toBe(false);
  expect(await encryptedSyncNative.supported()).toBe(false);
  expect(await encryptedSyncNative.supported()).toBe(false);
  expect(await encryptedSyncNative.supported()).toBe(true);
  expect(native.mock.calls).toEqual(Array.from({ length: 4 }, () => ['encrypted_sync_supported']));
});

it('sends only the current root and returns only contracted metadata', async () => {
  native.mockResolvedValueOnce('pending').mockResolvedValueOnce('completed').mockResolvedValueOnce('cancelled')
    .mockResolvedValueOnce({ openedRoot: '/pilot/recovered' }).mockResolvedValueOnce(undefined);
  expect(await encryptedSyncNative.status(root)).toBe('pending');
  expect(await encryptedSyncNative.createOrResume(root)).toBe('completed');
  expect(await encryptedSyncNative.recover(root)).toBe('cancelled');
  expect(await encryptedSyncNative.recover(root)).toEqual({ openedRoot: '/pilot/recovered' });
  expect(await encryptedSyncNative.revealRecoveryCode(root)).toBeUndefined();
  expect(native.mock.calls).toEqual([
    ['encrypted_sync_status', { root }],
    ['encrypted_sync_create_or_resume', { root }],
    ['encrypted_sync_recover', { root }],
    ['encrypted_sync_recover', { root }],
    ['encrypted_sync_reveal_recovery_code', { root }],
  ]);
});

it('resolves a conflict with native confirmation and only boolean metadata', async () => {
  native.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    .mockResolvedValueOnce({ note: 'unexpected' }).mockRejectedValueOnce('unexpected native detail');
  expect(await encryptedSyncNative.resolveNoteConflict(root)).toBe(false);
  expect(await encryptedSyncNative.resolveNoteConflict(root)).toBe(true);
  await expect(encryptedSyncNative.resolveNoteConflict(root)).rejects.toThrow('Invalid encrypted sync conflict result.');
  await expect(encryptedSyncNative.resolveNoteConflict(root)).rejects.toThrow(/^Encrypted sync request failed\.$/);
  expect(native.mock.calls).toEqual(Array.from({ length: 4 }, () => ['encrypted_sync_resolve_note_conflict', { root }]));
});

it('rejects invalid metadata and redacts native errors', async () => {
  native.mockResolvedValueOnce('unexpected').mockResolvedValueOnce(undefined).mockResolvedValueOnce({ openedRoot: root })
    .mockRejectedValueOnce(new Error('unexpected sensitive native detail'));
  await expect(encryptedSyncNative.status(root)).rejects.toThrow('Invalid encrypted sync status.');
  await expect(encryptedSyncNative.createOrResume(root)).rejects.toThrow('Invalid encrypted sync setup result.');
  await expect(encryptedSyncNative.recover(root)).rejects.toThrow('Invalid encrypted sync recovery result.');
  await expect(encryptedSyncNative.revealRecoveryCode(root)).rejects.toThrow(/^Encrypted sync request failed\.$/);
});
