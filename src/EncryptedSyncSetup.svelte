<script module lang="ts">
  import type { AccountSyncSnapshot } from './AccountSyncStatus.svelte';

  export type EncryptedSyncSetupProps = {
    root: string | null;
    beforeCreate?: (root: string) => boolean | Promise<boolean>;
    onRecovered?: (root: string) => void | Promise<void>;
    onEnrolled?: (root: string) => void;
    onOpen?: (root: string) => void;
    onOpenFolder?: () => void;
    /** Live state of the open vault; omit until its sync loop is running. */
    sync?: AccountSyncSnapshot;
    onPaused?: (paused: boolean) => void;
    onResolve?: () => Promise<void>;
  };
</script>

<script lang="ts">
  import { encryptedSyncNative, type AccountVault, type EncryptedSyncStatus } from './encrypted-sync-native';

  let { root, beforeCreate, onRecovered, onEnrolled, onOpen, onOpenFolder, sync, onPaused, onResolve }: EncryptedSyncSetupProps = $props();
  const id = $props.id();
  type Action = 'create' | 'recover' | 'reveal' | 'resolve';
  type Row = { vault: AccountVault; path?: string };
  type View = { root: string | null; status?: EncryptedSyncStatus; statusFailed?: boolean };
  const failures: Record<Action, string> = {
    create: 'Could not turn on sync. Check your connection and sign-in, then try again.',
    recover: 'Could not download the vault. Check your connection and recovery code, then try again.',
    reveal: 'Could not show the recovery code on this device.',
    resolve: 'Could not resolve the sync issue. Try again.',
  };
  let view = $state.raw<View>();
  let vaults = $state.raw<AccountVault[]>();
  let listError = $state('');
  let refresh = $state(0);
  let pending = $state<Action>();
  let downloading = $state<string>();
  let failed = $state<Action>();
  let error = $state('');
  let scopeToken: symbol | undefined;
  const active = $derived(view && view.root === root ? view : undefined);
  const current = $derived(root ? vaults?.find(vault => vault.roots.includes(root)) : undefined);
  // One row per folder, then vaults that are only on the account.
  const others = $derived((vaults ?? []).flatMap((vault): Row[] => {
    const elsewhere = vault.roots.filter(path => path !== root);
    if (elsewhere.length) return elsewhere.map(path => ({ vault, path }));
    return vault.roots.length ? [] : [{ vault }];
  }).sort((a, b) => Number(!a.path) - Number(!b.path) || label(a.vault).localeCompare(label(b.vault))));

  function folderName(path: string) { return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path; }
  function shortPath(path: string) { return path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, '~'); }
  // The loop checks for changes every few seconds; only call it syncing when there is work left.
  const live = $derived.by((): { label: string; problem?: boolean } | undefined => {
    if (!sync) return undefined;
    if (sync.paused) return { label: 'Paused' };
    if (sync.phase === 'attention') return { label: sync.error || 'Sync needs attention', problem: true };
    if (sync.phase === 'offline') return { label: 'Offline. Changes will sync when you reconnect.' };
    if (sync.phase === 'unavailable') return { label: 'Sync unavailable', problem: true };
    return { label: sync.lastSyncedAt && !sync.working ? 'Up to date' : 'Syncing…' };
  });
  function label(vault: AccountVault) { return vault.name ?? 'Unnamed vault'; }
  function location(vault: AccountVault, path?: string) {
    if (path) return shortPath(path);
    if (vault.name) return 'Not on this device';
    const hint = vault.created ? `created ${new Date(vault.created * 1000).toLocaleDateString()}` : `ID ${vault.id.slice(0, 8)}`;
    return `Not on this device · ${hint}`;
  }

  async function loadVaults(isCurrent: () => boolean) {
    listError = '';
    try {
      const list = await encryptedSyncNative.vaults();
      if (isCurrent()) vaults = list;
    } catch (reason) {
      if (isCurrent()) listError = reason instanceof Error ? reason.message : 'Could not load your vaults.';
    }
  }

  $effect(() => {
    const scope = root;
    // Retry from a clean capability and status check.
    void refresh;
    const token = scopeToken = Symbol();
    const isCurrent = () => token === scopeToken && root === scope;
    view = undefined;
    error = '';
    void (async () => {
      if (!(await encryptedSyncNative.supported()) || !isCurrent()) return;
      view = { root: scope };
      void loadVaults(isCurrent);
      if (!scope) return;
      try {
        const status = await encryptedSyncNative.status(scope);
        if (isCurrent()) view = { root: scope, status };
      } catch {
        if (isCurrent()) view = { root: scope, statusFailed: true };
      }
    })();
    return () => { scopeToken = undefined; };
  });

  async function perform(action: Action, vault?: string) {
    const startingView = active;
    if (!startingView || pending) return;
    const scope = startingView.root;
    if (action === 'create' && (!scope || !startingView.status || startingView.status === 'enrolled')) return;
    if (action === 'reveal' && startingView.status !== 'enrolled') return;

    const token = scopeToken;
    const isCurrent = () => token === scopeToken && scope === root;
    pending = failed = action;
    if (action === 'recover') downloading = vault;
    error = '';
    let attemptedCreate = false;
    try {
      if (action === 'create' && scope) {
        const saved = await beforeCreate?.(scope);
        if (!isCurrent()) return;
        if (saved === false) {
          error = 'Save pending edits before turning on sync.';
          return;
        }
        attemptedCreate = true;
        const result = await encryptedSyncNative.createOrResume(scope);
        if (isCurrent() && result === 'completed') onEnrolled?.(scope);
      } else if (action === 'recover') {
        const result = await encryptedSyncNative.recover(scope, vault);
        if (!isCurrent() || result === 'cancelled') return;
        try { await onRecovered?.(result.openedRoot); }
        catch { if (isCurrent()) error = `Downloaded to ${result.openedRoot}, but could not open it. Use Open another folder.`; }
      } else if (action === 'reveal' && scope) {
        await encryptedSyncNative.revealRecoveryCode(scope);
      } else if (action === 'resolve') {
        await onResolve?.();
      }
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : '';
      if (isCurrent()) error = (action === 'recover' || action === 'resolve') && message && message !== 'Encrypted sync request failed.' ? message : failures[action];
    } finally {
      // A failure can still leave a durable pending enrollment. Recheck before
      // letting the user try again; never assume the operation left no state.
      if (attemptedCreate && scope && isCurrent()) {
        try {
          const status = await encryptedSyncNative.status(scope);
          if (isCurrent()) view = { root: scope, status };
        } catch {
          if (isCurrent()) view = { root: scope, statusFailed: true };
        }
        if (isCurrent()) void loadVaults(isCurrent);
      }
      pending = downloading = undefined;
    }
  }
</script>

{#if active}
  {#if active.root}
    <section aria-labelledby={`${id}-open`}>
      <h3 id={`${id}-open`}>This vault</h3>
      <div class="row">
        <div><strong>{current?.name ?? folderName(active.root)}</strong><small title={active.root}>{shortPath(active.root)}</small>
          <small role="status" class:problem={active.statusFailed || live?.problem}>{active.statusFailed ? 'Could not check sync' : !active.status ? 'Checking sync…'
            : active.status === 'pending' ? 'Setup unfinished' : active.status === 'notEnrolled' ? 'Not synced' : live?.label ?? 'Sync is on'}</small></div>
        <div class="actions">
          {#if active.statusFailed}
            <button type="button" class="control" disabled={!!pending} onclick={() => refresh++}>Check again</button>
          {:else if active.status === 'enrolled'}
            {#if live?.problem && onResolve}
              <button type="button" class="control primary" disabled={!!pending} onclick={() => perform('resolve')}>Resolve…</button>
            {/if}
            {#if sync && onPaused}
              <button type="button" class="switch" role="switch" aria-label="Sync this vault" aria-checked={!sync.paused} disabled={!!pending} onclick={() => onPaused(!sync.paused)}><span></span></button>
            {/if}
          {:else if active.status}
            <button type="button" class="control primary" disabled={!!pending} onclick={() => perform('create')}>
              {pending === 'create' ? 'Turning on sync…' : active.status === 'pending' ? 'Finish setup…' : 'Turn on sync…'}</button>
          {/if}
        </div>
      </div>
      {#if active.status === 'enrolled'}
        <div class="row">
          <div><strong>Recovery code</strong><small>Needed to add a device. Writeback can’t replace it if lost.</small></div>
          <button type="button" class="control" aria-label="Show recovery code" disabled={!!pending} onclick={() => perform('reveal')}>Show…</button>
        </div>
      {/if}
      <div class="error" role="alert">{failed === 'recover' ? '' : error}</div>
    </section>
  {/if}
  <section aria-labelledby={`${id}-account`}>
    <h3 id={`${id}-account`}>{active.root ? 'Other synced vaults' : 'Synced vaults'}</h3>
    {#if listError}
      <div class="row"><p role="alert">{listError}</p><button type="button" class="control" onclick={() => { const token = scopeToken; void loadVaults(() => token === scopeToken); }}>Try again</button></div>
    {:else if !vaults}
      <p role="status">Loading vaults…</p>
    {:else if others.length}
      <ul>
        {#each others as { vault, path } (`${vault.id}:${path ?? ''}`)}
          <li class="row">
            <div><strong>{label(vault)}</strong><small title={path}>{location(vault, path)}</small></div>
            {#if path}
              <button type="button" class="control" aria-label={`Open ${label(vault)}`} disabled={!!pending} onclick={() => onOpen?.(path)}>Open</button>
            {:else}
              <button type="button" class="control" aria-label={`Download ${label(vault)}`} disabled={!!pending} onclick={() => perform('recover', vault.id)}>{downloading === vault.id ? 'Downloading…' : 'Download…'}</button>
            {/if}
          </li>
        {/each}
      </ul>
    {:else}
      <p>{active.root ? 'No other vaults' : 'No vaults yet'}</p>
    {/if}
    <div class="error" role="alert">{failed === 'recover' ? error : ''}</div>
    {#if onOpenFolder}
      <div class="row add"><div><strong>Sync another folder</strong><small>Open it, then turn on sync here.</small></div>
        <button type="button" class="control" disabled={!!pending} onclick={onOpenFolder}>Open folder…</button></div>
    {/if}
  </section>
  <div class="sr-only" role="status">{downloading ? 'Downloading vault…' : ''}</div>
{/if}

<style>
  ul { margin: 0; padding: 0; list-style: none; }
  p { margin: 0; padding: 8px 0; color: var(--muted); font-size: 12px; }
  .add { border-top: 1px solid var(--line); }
  .actions { flex: none; display: flex; align-items: center; gap: 10px; }
  .row small.problem, .error { color: var(--danger); font-size: 12px; }
  .error { margin-bottom: 8px; }
  .error:empty { display: none; }
</style>
