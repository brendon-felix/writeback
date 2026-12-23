import { invoke } from '@tauri-apps/api/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { autoSyncRequest, changeTime, exclusionValue, filterActivity, formatBytes, newestFirst, protectPaths, restoreRequest, syncAvailable, syncControl, syncEnabled } from './sync-ui';
import type { Change, SyncSnapshot } from './sync-ui';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

const sample: Change = { document_id: 'doc-1', revision: 3, kind: 'put', path: 'Folder/Note.md', device: 'Laptop' };
const tombstone: Change = { ...sample, revision: 8, kind: 'delete' };
const olderTombstone: Change = { ...sample, revision: 2, kind: 'delete' };
const otherFile: Change = { document_id: 'doc-2', revision: 10, kind: 'put', path: 'Other.md' };
const snapshot: SyncSnapshot = { phase: 'disabled', exclusions: [], activity: [], deleted: [], checkpoints: [], usage: null };

beforeEach(() => vi.mocked(invoke).mockReset());

it('uses the flat Tauri request shape and leaves the snake_case response unchanged', async () => {
  vi.mocked(invoke).mockResolvedValueOnce(snapshot).mockResolvedValueOnce([tombstone, sample]).mockResolvedValueOnce([]).mockResolvedValueOnce(snapshot);
  expect(await syncControl('/vault', { action: 'status' })).toBe(snapshot);
  expect(await syncControl('/vault', { action: 'history', documentId: 'doc-1' })).toEqual([tombstone, sample]);
  expect(await syncControl('/vault', { action: 'history', value: 'File not present in activity.md' })).toEqual([]);
  expect(await syncControl('/vault', { action: 'restore', documentId: 'doc-1', revision: 3, expectedHead: 8 })).toBe(snapshot);
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['sync_control', { action: 'status', root: '/vault' }],
    ['sync_control', { action: 'history', root: '/vault', documentId: 'doc-1' }],
    ['sync_control', { action: 'history', root: '/vault', value: 'File not present in activity.md' }],
    ['sync_control', { action: 'restore', root: '/vault', documentId: 'doc-1', revision: 3, expectedHead: 8 }],
  ]);
});

it('filters activity by type and case-insensitive terms across metadata', () => {
  const changes = [sample, tombstone, otherFile];
  expect(filterActivity(changes, '  laptop FOLDER/NOTE.md ', 'delete')).toEqual([tombstone]);
  expect(filterActivity(changes, 'deleted')).toEqual([tombstone]);
  expect(filterActivity(changes, 'lap other')).toEqual([]);
  expect(filterActivity(changes, '')).toEqual(changes);
});

it('sorts history newest first without changing the source order', () => {
  const changes = [sample, tombstone, otherFile];
  expect(newestFirst(changes)).toEqual([otherFile, tombstone, sample]);
  expect(changes).toEqual([sample, tombstone, otherFile]);
});

it('allows snapshots without an availability field, but never syncs unavailable vaults', () => {
  expect(syncAvailable(snapshot)).toBe(true);
  expect(syncEnabled(snapshot)).toBe(false);
  const unavailable = { ...snapshot, phase: 'synced', available: false } as const;
  expect(syncAvailable(unavailable)).toBe(false);
  expect(syncEnabled(unavailable)).toBe(false);
  expect(autoSyncRequest(unavailable)).toEqual({ action: 'status' });
});

it('refreshes without syncing when disabled, paused, or awaiting the initial status', () => {
  const paths = vi.fn(() => ['Draft.md']);
  expect(autoSyncRequest(undefined, paths)).toEqual({ action: 'status' });
  expect(autoSyncRequest(snapshot, paths)).toEqual({ action: 'status' });
  expect(autoSyncRequest({ ...snapshot, phase: 'paused' }, paths)).toEqual({ action: 'status' });
  expect(syncEnabled({ ...snapshot, phase: 'paused' })).toBe(true);
  expect(paths).not.toHaveBeenCalled();
});

it('retries enabled vaults and samples live protected paths for sync and mutations', async () => {
  const files = ['Draft.md'];
  const readPaths = () => files;
  const active = { ...snapshot, phase: 'offline' } as const;
  const request = autoSyncRequest(active, readPaths);
  files.push('Budget.xlsx');
  vi.mocked(invoke).mockResolvedValue(active);
  await syncControl('/vault', request);
  await syncControl('/vault', protectPaths({ action: 'resume' }, readPaths));
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['sync_control', { action: 'sync', root: '/vault', protectedPaths: ['Draft.md'] }],
    ['sync_control', { action: 'resume', root: '/vault', protectedPaths: ['Draft.md', 'Budget.xlsx'] }],
  ]);
});

describe('deleted-file restoration', () => {
  it('pins the displayed tombstone as the expected head regardless of history order', () => {
    expect(restoreRequest(tombstone, sample, [sample, otherFile, tombstone])).toEqual({
      action: 'restore', documentId: 'doc-1', revision: 3, expectedHead: 8,
    });
  });

  it('rejects live, stale, and incomplete heads', () => {
    expect(restoreRequest(tombstone, sample, [{ ...sample, revision: 9 }, tombstone, sample])).toBeUndefined();
    expect(restoreRequest(tombstone, sample, [{ ...tombstone, revision: 9 }, tombstone, sample])).toBeUndefined();
    expect(restoreRequest(tombstone, sample, [sample])).toBeUndefined();
    expect(restoreRequest(sample, sample, [tombstone, sample])).toBeUndefined();
  });

  it('requires an actual byte-bearing revision for the selected document', () => {
    expect(restoreRequest(tombstone, otherFile, [tombstone, otherFile])).toBeUndefined();
    expect(restoreRequest(tombstone, olderTombstone, [tombstone, olderTombstone, sample])).toBeUndefined();
    expect(restoreRequest(tombstone, sample, [tombstone])).toBeUndefined();
    const restored = { ...sample, revision: 4, kind: 'restore' };
    expect(restoreRequest(tombstone, restored, [tombstone, restored])?.revision).toBe(4);
  });
});

it('serializes exclusions without blank lines or duplicates, preserving order and spelling', () => {
  expect(exclusionValue(' Private\r\n\r\nSub Folder/Nested\r\n Private\r\nprivate')).toBe(' Private\nSub Folder/Nested\nprivate');
  expect(exclusionValue('\n \n')).toBe(' ');
});

it('formats zero usage and binary sizes without inventing a quota or missing date', () => {
  expect(formatBytes(0)).toBe('0 B');
  expect(formatBytes(1024)).toBe('1 KiB');
  expect(formatBytes(1024 ** 3)).toBe('1 GiB');
  expect(formatBytes(-1)).toBe('Unavailable');
  expect(changeTime(null)).toBe('');
  expect(changeTime(1_700_000_000)).toBe(changeTime(1_700_000_000_000));
});
