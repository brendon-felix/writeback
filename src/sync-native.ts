import { invoke } from '@tauri-apps/api/core';
import type { WorkspaceInfo } from './native';
import { SyncOnboardingError, type DownloadVaultRequest, type RemoteVault } from './sync-onboarding';

export type SyncAccountStatus = {
  configured: boolean;
  signedIn: boolean;
  signInPending: boolean;
  persistent: boolean;
  error: string | null;
};

function cancelled() { return new DOMException('Action cancelled.', 'AbortError'); }

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(command, args); }
  catch (error) {
    // These commands return fixed user-facing messages, not raw network errors.
    if (typeof error === 'string') throw new SyncOnboardingError(error);
    throw error;
  }
}

export const syncNative = {
  status: () => call<SyncAccountStatus>('sync_account_status'),
  supported: () => call<boolean>('account_replication_supported'),
  enrolled: (root: string) => call<boolean>('account_sync_enrolled', { root }),
  openEnrolled: (root: string) => call<WorkspaceInfo>('open_enrolled_workspace', { root }),
  tick: (root: string) => call<{ more: boolean; excludedHiddenEntries: number }>('account_sync_tick', { root }),
  enrollUpload: (root: string, name: string) => call<void>('account_sync_enroll_upload', { root, name }),
  signIn: async (signal: AbortSignal) => {
    if (signal.aborted) throw cancelled();
    const cancel = () => { void call<void>('sync_account_cancel').catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try { return await call<SyncAccountStatus>('sync_account_sign_in'); }
    catch (error) { if (signal.aborted) throw cancelled(); throw error; }
    finally { signal.removeEventListener('abort', cancel); }
  },
  signOut: () => call<SyncAccountStatus>('sync_account_sign_out'),
  list: () => call<RemoteVault[]>('sync_list_vaults'),
  chooseParent: async (signal: AbortSignal) => {
    if (signal.aborted) throw cancelled();
    const path = await call<string | null>('sync_pick_download_parent');
    if (signal.aborted) throw cancelled();
    return path;
  },
  downloadCopy: async ({ vault, destination }: DownloadVaultRequest, signal: AbortSignal, enroll = false) => {
    if (signal.aborted) throw cancelled();
    if (destination.kind !== 'new') throw new SyncOnboardingError('Choose a new folder for the downloaded copy.');
    const operationId = crypto.randomUUID();
    const cancel = () => { void call<void>('sync_cancel_download', { operationId }).catch(() => {}); };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      return await call<string>('sync_download_copy', { operationId, vaultId: vault.id, parent: destination.parent, folderName: destination.name, enroll });
    } catch (error) {
      if (error instanceof SyncOnboardingError && error.message === 'Vault download cancelled.') throw cancelled();
      throw error;
    } finally { signal.removeEventListener('abort', cancel); }
  },
};
