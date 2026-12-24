<script module lang="ts">
  export type AccountSyncPhase = 'idle' | 'synced' | 'syncing' | 'paused' | 'offline' | 'attention' | 'unavailable';
  type Timestamp = string | number;

  export type AccountSyncActivity = {
    label: string;
    at?: Timestamp | null;
  };

  export type AccountSyncSnapshot = {
    phase: AccountSyncPhase;
    paused?: boolean;
    message?: string | null;
    error?: string | null;
    lastSyncedAt?: Timestamp | null;
    /** Newest first; omit when activity is not available. */
    activity?: readonly AccountSyncActivity[] | null;
  };

  /** Reject with a user-facing error on failure. Completion alone does not change the displayed snapshot. */
  type SyncAction = () => void | Promise<void>;

  export type AccountSyncStatusProps = {
    vaultKey: string;
    status?: AccountSyncSnapshot | null;
    statusError?: string | null;
    onPause?: SyncAction;
    onResume?: SyncAction;
    onSyncNow?: SyncAction;
    onRefresh?: SyncAction;
    /** Opens the caller's recovery flow; this control does not restore anything itself. */
    onOpenRecovery?: SyncAction;
    onResolveConflict?: SyncAction;
  };
</script>

<script lang="ts">
  import { AlertCircle, Check, Cloud, CloudOff, LoaderCircle, Pause, RefreshCw } from 'lucide-svelte';

  let { vaultKey, status, statusError, onPause, onResume, onSyncNow, onRefresh, onOpenRecovery, onResolveConflict }: AccountSyncStatusProps = $props();
  const id = $props.id();
  const panelId = `${id}-account-sync`;
  const labels = {
    idle: 'Account sync ready', synced: 'Account sync up to date', syncing: 'Syncing account vault',
    paused: 'Account sync paused', offline: 'Account sync offline', attention: 'Account sync needs attention',
    unavailable: 'Account sync unavailable', loading: 'Checking account sync status',
  } as const;
  const icons = {
    idle: Cloud, synced: Check, syncing: RefreshCw, paused: Pause, offline: CloudOff,
    attention: AlertCircle, unavailable: CloudOff, loading: LoaderCircle,
  } as const;
  const working = {
    pause: 'Pausing sync…', resume: 'Resuming sync…', sync: 'Requesting sync…',
    refresh: 'Checking account sync status…', recovery: 'Opening recovery…', conflict: 'Checking for a note conflict…',
  } as const;
  type Action = keyof typeof working;

  let host = $state<HTMLDivElement>();
  let trigger = $state<HTMLButtonElement>();
  let open = $state(false);
  let pending = $state<Action>();
  let actionError = $state('');
  let generation = 0;

  $effect.pre(() => {
    // Do not keep a disclosure, request, or error from a different active vault.
    void vaultKey;
    open = false;
    pending = undefined;
    actionError = '';
    return () => { generation++; };
  });

  const error = $derived(statusError || status?.error);
  const phase = $derived(actionError || error ? 'attention' : status?.phase ?? 'loading');
  const StatusIcon = $derived(icons[phase]);
  const paused = $derived(status?.paused ?? status?.phase === 'paused');
  const toggleSync = $derived(paused ? onResume : onPause);
  const controlsUnavailable = $derived(!status || !!statusError || status.phase === 'unavailable' || status.phase === 'syncing');
  const lastSynced = $derived(formatTime(status?.lastSyncedAt));

  async function run(action: Action, callback: SyncAction | undefined, blocked = false) {
    if (!callback || pending || blocked) return;
    const request = ++generation;
    const scope = vaultKey;
    pending = action;
    actionError = '';
    try {
      await callback();
    } catch (reason) {
      if (request === generation && scope === vaultKey) {
        actionError = (reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : '')
          || 'The account sync request failed.';
      }
    } finally {
      if (request === generation && scope === vaultKey) pending = undefined;
    }
  }

  function outside(event: PointerEvent) {
    if (open && host && !event.composedPath().includes(host)) open = false;
  }

  function onKeydown(event: KeyboardEvent) {
    if (!open || event.key !== 'Escape' || event.defaultPrevented) return;
    if (host?.contains(document.activeElement)) {
      event.preventDefault();
      trigger?.focus();
    }
    open = false;
  }

  function formatTime(value?: Timestamp | null) {
    if (value == null || value === '' || (typeof value === 'number' && value <= 0)) return undefined;
    const date = new Date(typeof value === 'number' && value < 100_000_000_000 ? value * 1000 : value);
    if (!Number.isFinite(date.getTime())) return undefined;
    return { iso: date.toISOString(), label: date.toLocaleString() };
  }
</script>

<svelte:window onpointerdown={outside} onkeydown={onKeydown} />

<div class="account-sync-status" bind:this={host}>
  <button type="button" class="status-trigger glass" data-phase={phase} title={labels[phase]}
    aria-label={`${labels[phase]} — Account sync controls`} aria-expanded={open} aria-controls={panelId}
    bind:this={trigger} onclick={() => { open = !open; }}>
    <StatusIcon size={17} aria-hidden="true" class={phase === 'syncing' || phase === 'loading' ? 'account-sync-spin' : undefined} />
  </button>
  <span class="visually-hidden" role="status">{pending ? working[pending] : labels[phase]}</span>
  <div class="sync-panel legible" id={panelId} role="group" aria-label="Account sync controls" hidden={!open}>
    <header><strong>{labels[phase]}</strong><span>Account vault</span></header>
    {#if paused && phase !== 'paused'}<p>Sync is paused.</p>{/if}
    {#if status?.message && status.message !== error}<p>{status.message}</p>{/if}
    {#if error}<p class="error">{error}</p>{/if}
    {#if actionError && actionError !== error}<p class="error" role="alert">{actionError}</p>{/if}
    {#if pending}<p>{working[pending]}</p>{/if}
    {#if lastSynced}<p>Last successful sync: <time datetime={lastSynced.iso}>{lastSynced.label}</time></p>{/if}

    {#if toggleSync}
      <button type="button" aria-disabled={!!pending || controlsUnavailable}
        onclick={() => void run(paused ? 'resume' : 'pause', toggleSync, controlsUnavailable)}>{paused ? 'Resume sync' : 'Pause sync'}</button>
    {/if}
    {#if onSyncNow}
      <button type="button" aria-disabled={!!pending || controlsUnavailable || paused}
        onclick={() => void run('sync', onSyncNow, controlsUnavailable || paused)}>Sync now</button>
    {/if}
    {#if onRefresh}
      <button type="button" aria-disabled={!!pending} onclick={() => void run('refresh', onRefresh)}>Check status</button>
    {/if}
    {#if onResolveConflict && phase === 'attention'}
      <button type="button" aria-disabled={!!pending} onclick={() => void run('conflict', onResolveConflict)}>Resolve note conflict…</button>
    {/if}
    {#if onOpenRecovery}
      <button type="button" aria-disabled={!!pending} onclick={() => void run('recovery', onOpenRecovery)}>Open recovery…</button>
    {/if}

    <div class="activity" role="group" aria-label="Recent activity">
      <strong>Recent activity</strong>
      {#if status?.activity?.length}
        <ul>
          {#each status.activity.slice(0, 5) as entry}
            {@const at = formatTime(entry.at)}
            <li>{entry.label}{#if at}<time datetime={at.iso}>{at.label}</time>{/if}</li>
          {/each}
        </ul>
      {:else}
        <p>{status?.activity ? 'No recent sync activity.' : 'Recent sync activity is not available.'}</p>
      {/if}
    </div>
  </div>
</div>

<style>
  .account-sync-status { position: absolute; z-index: 5; right: 68px; bottom: 20px; }
  .status-trigger { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; color: var(--muted); }
  .status-trigger[data-phase='synced'], .status-trigger[data-phase='syncing'] { color: var(--teal); }
  .status-trigger[data-phase='attention'] { color: var(--danger); }
  .status-trigger:hover, .status-trigger[aria-expanded='true'] { background: var(--raised); }
  .status-trigger :global(.account-sync-spin) { animation: spin 1.4s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .status-trigger :global(.account-sync-spin) { animation: none; } }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .sync-panel { position: absolute; bottom: calc(100% + 8px); right: 0; width: min(280px, calc(100vw - 80px)); max-height: calc(100vh - 78px); overflow: auto; overflow-wrap: anywhere; padding: 6px; border-radius: 12px; }
  header, .activity { padding: 5px 8px; }
  header { border-bottom: 1px solid var(--line); margin-bottom: 5px; }
  .activity { border-top: 1px solid var(--line); margin-top: 5px; }
  header span, .activity time { display: block; color: var(--muted); font-size: 11px; }
  p { color: var(--muted); margin: 6px 8px; }
  p.error { color: var(--danger); }
  .sync-panel button { display: block; width: 100%; text-align: left; padding: 6px 8px; border-radius: 6px; }
  .sync-panel button[aria-disabled='true'] { color: var(--muted); cursor: default; }
  .sync-panel button[aria-disabled='false']:hover { background: var(--rail-hover); }
  .status-trigger:focus-visible, .sync-panel button:focus-visible { outline: 2px solid var(--teal); outline-offset: -2px; }
  .activity p { margin: 4px 0 0; }
  .activity ul { margin: 4px 0 0; padding-left: 1.25em; }
  .activity li + li { margin-top: 4px; }
</style>
