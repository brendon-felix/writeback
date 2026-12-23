import { invoke } from '@tauri-apps/api/core';

export const phaseLabels = {
  disabled: 'Sync off',
  paused: 'Sync paused',
  syncing: 'Syncing',
  synced: 'Fully synced',
  offline: 'Sync offline',
  attention: 'Sync needs attention',
} as const;

export type SyncPhase = keyof typeof phaseLabels;

export type Change = {
  document_id: string;
  revision: number;
  kind: string;
  path?: string | null;
  created_at?: number | null;
  device?: string | null;
  source_revision?: number | null;
};

export type SyncSnapshot = {
  phase: SyncPhase;
  available?: boolean;
  exclusions: string[];
  activity: Change[];
  deleted: Change[];
  checkpoints: { name: string; sequence: number }[];
  usage: { live_bytes: number; history_bytes: number } | null;
  message?: string | null;
  has_more_activity?: boolean;
  has_more_deleted?: boolean;
};

export type HistoryRequest = { action: 'history' } & (
  { documentId: string; value?: never } | { value: string; documentId?: never }
);

type SnapshotRequest = { action: 'status' } | (SyncMutation & { protectedPaths?: string[] });

export type SyncMutation =
  | { action: 'enable' | 'disable' | 'pause' | 'resume' | 'sync' }
  | { action: 'exclusions' | 'checkpoint'; value: string }
  | { action: 'restore'; documentId: string; revision: number; expectedHead: number };

export function syncAvailable(snapshot?: SyncSnapshot) {
  return snapshot?.available !== false;
}

export function syncEnabled(snapshot?: SyncSnapshot) {
  return !!snapshot && syncAvailable(snapshot) && snapshot.phase !== 'disabled';
}

export function autoSyncRequest(snapshot: SyncSnapshot | undefined, protectedPaths?: () => string[]): SnapshotRequest {
  if (!syncEnabled(snapshot) || snapshot?.phase === 'paused') return { action: 'status' };
  return protectPaths({ action: 'sync' }, protectedPaths);
}

export function protectPaths(request: SyncMutation, readPaths?: () => string[]) {
  return readPaths ? { ...request, protectedPaths: [...readPaths()] } : request;
}

export function syncControl(root: string, request: HistoryRequest): Promise<Change[]>;
export function syncControl(root: string, request: SnapshotRequest): Promise<SyncSnapshot>;
export function syncControl(root: string, request: HistoryRequest | SnapshotRequest) {
  return invoke<SyncSnapshot | Change[]>('sync_control', { ...request, root });
}

export function changeLabel(kind: string) {
  switch (kind) {
    case 'put': return 'Saved';
    case 'delete': return 'Deleted';
    case 'restore': return 'Restored';
    default: return kind.replace(/[-_]/g, ' ');
  }
}

export function filterActivity(changes: Change[], query: string, kind = '') {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  return changes.filter((change) => {
    if (kind && change.kind !== kind) return false;
    const text = [change.path, change.document_id, change.device, change.kind, changeLabel(change.kind), change.revision]
      .join(' ').toLowerCase();
    return terms.every((term) => text.includes(term));
  });
}

export function newestFirst(changes: Change[]) {
  return [...changes].sort((a, b) => b.revision - a.revision);
}

export function restoreRequest(tombstone: Change, source: Change, history: Change[]) {
  const documentId = tombstone.document_id;
  const versions = history.filter((change) => change.document_id === documentId);
  const [head] = newestFirst(versions);
  if (!head || tombstone.kind !== 'delete' || head.kind !== 'delete' || head.revision !== tombstone.revision
    || !Number.isSafeInteger(head.revision) || !Number.isSafeInteger(source.revision) || source.revision <= 0
    || source.revision >= head.revision || source.document_id !== documentId
    || !versions.some((change) => change.revision === source.revision && change.kind === source.kind
      && (change.kind === 'put' || change.kind === 'restore'))) return undefined;
  return { action: 'restore', documentId, revision: source.revision, expectedHead: head.revision } as const;
}

export function exclusionValue(text: string) {
  return [...new Set(text.split(/\r?\n/).filter(Boolean))].join('\n');
}

export function formatBytes(bytes: number) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Unavailable';
  let value = bytes;
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0;
  while (value >= 1024 && i < units.length - 1) { value /= 1024; i++; }
  return `${value.toLocaleString(undefined, { maximumFractionDigits: i ? 1 : 0 })} ${units[i]}`;
}

export function changeTime(timestamp?: number | null) {
  if (timestamp == null || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp < 100_000_000_000 ? timestamp * 1000 : timestamp);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString();
}

export function syncError(reason: unknown) {
  if (reason instanceof Error) return reason.message || 'The sync request failed.';
  if (typeof reason === 'string' && reason) return reason;
  if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') return reason.message;
  return 'The sync request failed.';
}
