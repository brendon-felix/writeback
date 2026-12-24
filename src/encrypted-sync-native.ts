import { invoke } from '@tauri-apps/api/core';

export type EncryptedSyncStatus = 'notEnrolled' | 'pending' | 'enrolled';
export type EncryptedSyncSetupResult = 'completed' | 'cancelled';
export type EncryptedSyncRecoveryResult = 'cancelled' | { openedRoot: string };

// Keep rejected IPC details out of the webview UI and logs.
async function call<T>(command: string, root: string | null): Promise<T> {
  try { return await invoke<T>(command, { root }); }
  catch { throw new Error('Encrypted sync request failed.'); }
}

// Only non-secret workspace metadata is part of this contract. The native side
// selects recovery sources/destinations and handles code entry and display.
export const encryptedSyncNative = {
  async expected(): Promise<boolean> {
    const result = await invoke<unknown>('encrypted_sync_expected');
    if (typeof result === 'boolean') return result;
    throw new Error('Invalid sync mode.');
  },
  async supported(): Promise<boolean> {
    try { return (await invoke<unknown>('encrypted_sync_supported')) === true; }
    catch { return false; }
  },
  async status(root: string): Promise<EncryptedSyncStatus> {
    const result = await call<unknown>('encrypted_sync_status', root);
    if (result === 'notEnrolled' || result === 'pending' || result === 'enrolled') return result;
    throw new Error('Invalid encrypted sync status.');
  },
  async createOrResume(root: string): Promise<EncryptedSyncSetupResult> {
    const result = await call<unknown>('encrypted_sync_create_or_resume', root);
    if (result === 'completed' || result === 'cancelled') return result;
    throw new Error('Invalid encrypted sync setup result.');
  },
  async recover(root: string | null): Promise<EncryptedSyncRecoveryResult> {
    const result = await call<unknown>('encrypted_sync_recover', root);
    if (result === 'cancelled') return result;
    if (result && typeof result === 'object' && 'openedRoot' in result &&
      typeof result.openedRoot === 'string' && result.openedRoot.trim() && result.openedRoot !== root) {
      return { openedRoot: result.openedRoot };
    }
    throw new Error('Invalid encrypted sync recovery result.');
  },
  async resolveNoteConflict(root: string): Promise<boolean> {
    const result = await call<unknown>('encrypted_sync_resolve_note_conflict', root);
    if (typeof result === 'boolean') return result;
    throw new Error('Invalid encrypted sync conflict result.');
  },
  async revealRecoveryCode(root: string): Promise<void> {
    await call<void>('encrypted_sync_reveal_recovery_code', root);
  },
};
