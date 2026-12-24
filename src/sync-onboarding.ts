export type SyncAccount = { label: string };
export type RemoteVault = { id: string; name: string };
export type LocalVault = { root: string; name: string };
export type DownloadDestination =
  | { kind: 'existing'; path: string }
  | { kind: 'new'; parent: string; name: string };
export type DownloadVaultRequest = { vault: RemoteVault; destination: DownloadDestination };
export type CreateVaultRequest = { source: LocalVault; name: string };

/** An adapter may explicitly provide a safe, user-facing message (never credentials or raw transport errors). */
export class SyncOnboardingError extends Error {}

export type SyncOnboardingProps = {
  /** The parent owns the provider session; supply a new account object when the session changes. */
  account?: SyncAccount | null;
  activeVault?: LocalVault | null;
  /** Open the provider's browser sign-in and update account after it completes. */
  onSignIn?: (signal: AbortSignal) => Promise<void>;
  /** When false, offer only a new folder under a chosen parent. Defaults to true. */
  allowExistingFolder?: boolean;
  /** Offer one-time downloads only, with no ongoing sync or remote vault creation. */
  copyOnly?: boolean;
  onSignOut?: (signal: AbortSignal) => Promise<void>;
  onListVaults?: (signal: AbortSignal) => Promise<readonly RemoteVault[]>;
  /** Return null/undefined if the native folder picker is dismissed. */
  onChooseFolder?: (signal: AbortSignal) => Promise<string | null | undefined>;
  /** Revalidate the destination at write time: it must be empty or a nonexistent child; never merge. */
  onDownload?: (request: DownloadVaultRequest, signal: AbortSignal) => Promise<string | void>;
  /** Open a successfully published, enrolled folder; do not download it again on failure. */
  onOpenDownloaded?: (root: string) => Promise<void>;
  /** Verify the source is still eligible. Resolve only after the requested upload/setup completes. */
  onCreate?: (request: CreateVaultRequest, signal: AbortSignal) => Promise<void>;
};

// Transfer adapters should make retries safe and reject with AbortError only if the operation was stopped safely.
export function downloadFolderKind(preferred: DownloadDestination['kind'], allowExistingFolder = true): DownloadDestination['kind'] {
  return allowExistingFolder ? preferred : 'new';
}

export function newVaultFolderName(input: string): string | undefined {
  const name = input.trim();
  if (!name || name === '.' || /[<>:"/\\|?*\x00-\x1f]|\.$/.test(name)) return undefined;
  if (/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name)) return undefined;
  return name;
}

export function downloadDestination(kind: DownloadDestination['kind'], folder: string, folderName: string): DownloadDestination | undefined {
  if (!folder.trim()) return undefined;
  if (kind === 'existing') return { kind, path: folder };
  const name = newVaultFolderName(folderName);
  if (name) return { kind, parent: folder, name };
}

export function onboardingError(error: unknown, fallback: string): string {
  return error instanceof SyncOnboardingError && error.message.trim() ? error.message : fallback;
}
