import { invoke } from '@tauri-apps/api/core';

export type EncryptedSyncStatus = 'notEnrolled' | 'pending' | 'enrolled';
export type EncryptedSyncSetupResult = 'completed' | 'cancelled';
export type EncryptedSyncRecoveryResult = 'cancelled' | { openedRoot: string };
export type AccountVault = { id: string; name: string | null; created: number | null; empty: boolean; roots: string[] };

// Fixed native messages that tell the user what to do next. Everything else is redacted.
const helpful = new Set([
  'That recovery code is for a different vault.',
  'Enter a complete Writeback recovery code.',
  'This vault is no longer on your account.',
  'Choose a location outside the active vault.',
  'That recovery code did not unlock this vault. Copy it again from a device that has the vault.',
  'Could not save the vault key in this device’s secure storage. Unlock it, then try again.',
  'Could not reach the sync server. Check your connection, then try again.',
  'Could not save the vault in that folder. Check its permissions and free space.',
  'Encrypted sync could not complete. Check the signed-in account, secure storage, and local vault before retrying.',
  'The vault is busy.',
  'The sign-in session changed. Try again.',
  'Could not reach the Writeback Sync service.',
  'Could not load your vaults. Check your connection and sign-in.',
]);

// Keep rejected IPC details out of the webview UI and logs.
async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try { return await invoke<T>(command, args); }
  catch (error) { throw new Error(typeof error === 'string' && helpful.has(error) ? error : 'Encrypted sync request failed.'); }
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
    const result = await call<unknown>('encrypted_sync_status', { root });
    if (result === 'notEnrolled' || result === 'pending' || result === 'enrolled') return result;
    throw new Error('Invalid encrypted sync status.');
  },
  async createOrResume(root: string): Promise<EncryptedSyncSetupResult> {
    const result = await call<unknown>('encrypted_sync_create_or_resume', { root });
    if (result === 'completed' || result === 'cancelled') return result;
    throw new Error('Invalid encrypted sync setup result.');
  },
  async vaults(): Promise<AccountVault[]> {
    const result = await call<unknown>('encrypted_sync_vaults');
    if (Array.isArray(result) && result.every(item => item && typeof item.id === 'string' && Array.isArray(item.roots))) return result;
    throw new Error('Invalid vault list.');
  },
  async recover(root: string | null, vault?: string): Promise<EncryptedSyncRecoveryResult> {
    const result = await call<unknown>('encrypted_sync_recover', { root, ...(vault ? { vault } : {}) });
    if (result === 'cancelled') return result;
    if (result && typeof result === 'object' && 'openedRoot' in result &&
      typeof result.openedRoot === 'string' && result.openedRoot.trim() && result.openedRoot !== root) {
      return { openedRoot: result.openedRoot };
    }
    throw new Error('Invalid encrypted sync recovery result.');
  },
  async resolveNoteConflict(root: string): Promise<boolean> {
    const result = await call<unknown>('encrypted_sync_resolve_note_conflict', { root });
    if (typeof result === 'boolean') return result;
    throw new Error('Invalid encrypted sync conflict result.');
  },
  async revealRecoveryCode(root: string): Promise<void> {
    await call<void>('encrypted_sync_reveal_recovery_code', { root });
  },
};
