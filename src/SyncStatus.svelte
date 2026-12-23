<script lang="ts">
  import { AlertCircle, Check, CloudOff, LoaderCircle, Pause, RefreshCw, X } from 'lucide-svelte';
  import { tick, untrack } from 'svelte';
  import {
    autoSyncRequest, changeLabel, changeTime, exclusionValue, filterActivity, formatBytes,
    newestFirst, phaseLabels, protectPaths, restoreRequest, syncAvailable, syncControl, syncEnabled, syncError,
  } from './sync-ui';
  import type { Change, HistoryRequest, SyncMutation, SyncSnapshot } from './sync-ui';

  let { root, activePath, protectedPaths, refreshKey }: {
    root: string; activePath?: string; protectedPaths?: () => string[]; refreshKey?: number;
  } = $props();
  const titles = { activity: 'Activity log', deleted: 'Deleted files', history: 'Version history', checkpoints: 'Checkpoints', settings: 'Sync settings' };
  type View = keyof typeof titles;
  type Session = { root: string; refreshKey?: number; busy: boolean; queued: boolean };
  let session: Session | undefined;
  let host = $state<HTMLDivElement>();
  let trigger = $state<HTMLButtonElement>();
  let panel = $state<HTMLDivElement>();
  let dialog = $state<HTMLDialogElement>();
  let heading = $state<HTMLHeadingElement>();
  let menu = $state(false);
  let view = $state<View>();
  let snapshot = $state.raw<SyncSnapshot>();
  let statusError = $state('');
  let actionError = $state('');
  let feedback = $state('');
  let pending = $state<SyncMutation['action']>();
  let background = $state<'status' | 'sync'>();
  let query = $state('');
  let kind = $state('');
  let historyOf = $state.raw<{ label: string; request: HistoryRequest }>();
  let tombstone = $state.raw<Change>();
  let history = $state.raw<Change[]>([]);
  let historyPending = $state(false);
  let historyError = $state('');
  let historyRequest = 0;
  let restoreChoice = $state.raw<Change>();
  let confirmation = $state<HTMLDivElement>();
  let checkpoint = $state('');
  let exclusions = $state('');
  let priorExclusions = $state('');
  let synthetic = $state(false);

  const activity = $derived(snapshot?.activity ?? []);
  const visibleActivity = $derived(filterActivity(activity, query, kind));
  const kinds = $derived([...new Set(activity.map((change) => change.kind))].sort());
  const available = $derived(syncAvailable(snapshot));
  const enabled = $derived(syncEnabled(snapshot));
  const phase = $derived(background === 'sync' || pending === 'sync' ? 'syncing' : statusError ? 'attention' : snapshot?.phase);
  const statusLabel = $derived(phase ? phaseLabels[phase] : 'Checking sync status');
  const StatusIcon = $derived(phase === 'synced' ? Check : phase === 'paused' ? Pause : phase === 'attention'
    ? AlertCircle : phase === 'syncing' ? RefreshCw : phase ? CloudOff : LoaderCircle);
  const storedExclusions = $derived(snapshot?.exclusions.join('\n') ?? '');
  const newExclusions = $derived(exclusionValue(exclusions));
  const usable = $derived(!!snapshot && available && !background && !pending);
  const selectedTombstone = $derived(tombstone && snapshot?.deleted.some((entry) =>
    entry.document_id === tombstone?.document_id && entry.revision === tombstone?.revision) ? tombstone : undefined);

  $effect(() => {
    const current: Session = { root, refreshKey: untrack(() => refreshKey), busy: false, queued: false };
    session = current;
    snapshot = undefined;
    statusError = actionError = feedback = '';
    query = kind = checkpoint = '';
    synthetic = false;
    pending = background = undefined;
    menu = false;
    view = undefined;
    untrack(() => {
      dialog?.close();
      void refresh(current);
    });
    historyRequest++;
    const timer = setInterval(() => void refresh(current, true), 5000);
    return () => {
      clearInterval(timer);
      session = undefined;
      historyRequest++;
    };
  });

  $effect(() => {
    const key = refreshKey;
    untrack(() => {
      const current = session;
      if (!current || current.refreshKey === key) return;
      current.refreshKey = key;
      if (current.busy) current.queued = true;
      else void refresh(current, true);
    });
  });

  function finishJob(current: Session) {
    current.busy = false;
    if (current !== session || !current.queued) return;
    current.queued = false;
    void refresh(current, true);
  }

  function applySnapshot(next: SyncSnapshot) {
    snapshot = next;
    statusError = '';
    if (next.available === false) {
      menu = false;
      dialog?.close();
      view = undefined;
    }
  }

  async function refresh(current = session, automatic = false) {
    if (!current?.root || current !== session || current.root !== root || current.busy) return;
    current.busy = true;
    try {
      const request = automatic ? autoSyncRequest(snapshot, protectedPaths) : { action: 'status' as const };
      background = request.action === 'sync' ? 'sync' : 'status';
      const next = await syncControl(current.root, request);
      if (current === session) applySnapshot(next);
    } catch (reason) {
      if (current === session) statusError = syncError(reason);
    } finally {
      if (current === session) background = undefined;
      finishJob(current);
    }
  }

  async function mutate(request: SyncMutation) {
    const current = session;
    if (!current || current.root !== root || current.busy || !usable) return false;
    current.busy = true;
    pending = request.action;
    actionError = feedback = '';
    try {
      const next = await syncControl(current.root, protectPaths(request, protectedPaths));
      if (current !== session) return false;
      applySnapshot(next);
      return next.available !== false;
    } catch (reason) {
      if (current === session) actionError = syncError(reason);
      return false;
    } finally {
      if (current === session) pending = undefined;
      finishJob(current);
    }
  }

  async function menuAction(request: SyncMutation) {
    await mutate(request);
    if (!menu) return;
    await tick();
    if (menu && (!host?.contains(document.activeElement) || document.activeElement?.matches(':disabled'))) trigger?.focus();
  }

  async function toggleMenu() {
    menu = !menu;
    if (!menu) return;
    await tick();
    if (menu) panel?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }

  function outside(event: PointerEvent) {
    if (menu && host && !event.composedPath().includes(host)) menu = false;
  }

  function menuKeys(event: KeyboardEvent) {
    if (menu && event.key === 'Escape') {
      event.preventDefault();
      menu = false;
      trigger?.focus();
    }
  }

  async function openView(next: View, message = '') {
    menu = false;
    view = next;
    actionError = '';
    feedback = message;
    restoreChoice = undefined;
    await tick();
    if (view !== next || !dialog?.isConnected) return;
    if (!dialog.open) dialog.showModal();
    heading?.focus();
  }

  function closeView() {
    view = undefined;
    restoreChoice = undefined;
    historyRequest++;
    trigger?.focus();
  }

  function loadExclusions() {
    priorExclusions = exclusions = storedExclusions;
  }

  function openSettings() {
    loadExclusions();
    synthetic = false;
    void openView('settings');
  }

  async function saveExclusions() {
    if (priorExclusions !== storedExclusions || newExclusions === storedExclusions) return;
    if (await mutate({ action: 'exclusions', value: newExclusions })) {
      loadExclusions();
      feedback = 'Exclusions saved.';
    }
  }

  async function createCheckpoint() {
    const value = checkpoint.trim();
    if (value && await mutate({ action: 'checkpoint', value })) {
      checkpoint = '';
      feedback = 'Checkpoint created.';
    }
  }

  async function openHistory(target: { label: string; request: HistoryRequest }, deleted?: Change) {
    const current = session;
    if (!current || current.root !== root) return;
    const id = ++historyRequest;
    historyOf = target;
    tombstone = deleted;
    history = [];
    historyError = '';
    historyPending = true;
    void openView('history');
    try {
      const entries = await syncControl(current.root, target.request);
      if (historyRequest === id && current === session) history = newestFirst(deleted ? entries.filter((entry) => entry.document_id === deleted.document_id) : entries);
    } catch (reason) {
      if (historyRequest === id && current === session) historyError = syncError(reason);
    } finally {
      if (historyRequest === id && current === session) historyPending = false;
    }
  }

  async function chooseRestore(entry: Change) {
    restoreChoice = entry;
    actionError = '';
    await tick();
    confirmation?.querySelector<HTMLButtonElement>('button')?.focus();
  }

  async function confirmRestore() {
    if (!restoreChoice || !selectedTombstone) return;
    const request = restoreRequest(selectedTombstone, restoreChoice, history);
    if (!request) return;
    const current = session;
    const id = historyRequest;
    const restored = await mutate(request);
    if (current !== session || id !== historyRequest || view !== 'history') return;
    restoreChoice = undefined;
    if (restored) {
      await openView('deleted', 'Version restored.');
    } else {
      // Do not silently retry with a different head. The user must review fresh history.
      history = [];
      historyError = 'Reload version history before trying again.';
      void refresh();
      heading?.focus();
    }
  }

  function entryName(entry: Change) { return entry.path || entry.document_id; }
</script>

<svelte:window onpointerdown={outside} onkeydown={menuKeys} />

{#if available}
<div class="sync-status" bind:this={host}>
  <button type="button" class="status-trigger glass" data-phase={phase} aria-label={`${statusLabel} — Sync controls`}
    title={statusLabel} aria-expanded={menu} aria-controls="sync-controls" bind:this={trigger} onclick={toggleMenu}>
    <StatusIcon size={17} aria-hidden="true" class={phase === 'syncing' || !phase ? 'sync-spin' : undefined} />
  </button>
  <span class="visually-hidden" role="status">{statusLabel}</span>
  <div class="sync-panel legible" id="sync-controls" role="group" aria-label="Sync controls" hidden={!menu} bind:this={panel}>
    <header><strong>{statusLabel}</strong><span>Synthetic sync pilot</span></header>
    {#if statusError || snapshot?.message}<p>{statusError || snapshot?.message}</p>{/if}
    {#if actionError && !view}<p class="error" role="alert">{actionError}</p>{/if}
    {#if pending}<p role="status">Working…</p>{/if}
    {#if !snapshot || statusError}
      <button disabled={!!background || !!pending} onclick={() => void refresh(session, true)}>Check status</button>
    {/if}
    {#if snapshot && enabled}
      {#if snapshot.phase === 'paused'}
        <button disabled={!usable} onclick={() => void menuAction({ action: 'resume' })}>Resume sync</button>
      {:else}
        <button disabled={!usable} onclick={() => void menuAction({ action: 'pause' })}>Pause sync</button>
        <button disabled={!usable || snapshot.phase === 'syncing'} onclick={() => void menuAction({ action: 'sync' })}>Sync now</button>
      {/if}
      {#if activePath}
        {@const path = activePath}
        <button onclick={() => void openHistory({ label: path, request: { action: 'history', value: path } })}>Current file version history</button>
      {/if}
      <button onclick={() => void openView('activity')}>Activity log</button>
      <button onclick={() => void openView('deleted')}>Deleted files</button>
      <button onclick={() => void openView('checkpoints')}>Checkpoints</button>
    {/if}
    <button onclick={openSettings}>Sync settings</button>
  </div>
</div>

<dialog bind:this={dialog} aria-labelledby="sync-dialog-title" onclose={() => { if (!dialog?.open) closeView(); }} class="sync-dialog legible">
  {#if view}
    <header class="dialog-header">
      <h2 tabindex="-1" id="sync-dialog-title" bind:this={heading}>{titles[view]}</h2>
      <button type="button" class="icon" aria-label="Close sync dialog" title="Close" onclick={() => dialog?.close()}><X size={17} aria-hidden="true" /></button>
    </header>
    <div class="dialog-body">
      {#if statusError || snapshot?.message}<p>{statusError || snapshot?.message}</p>{/if}
      {#if actionError}<p class="error" role="alert">{actionError}</p>{/if}
      {#if feedback}<p role="status">{feedback}</p>{/if}
      {#if pending}<p role="status">Working…</p>{/if}

      {#if view === 'activity'}
        <div class="filters">
          <label>Search activity <input type="search" bind:value={query} placeholder="Path, device, or revision" /></label>
          <label>Change type
            <select bind:value={kind}>
              <option value="">All changes</option>
              {#each kinds as option}<option value={option}>{changeLabel(option)}</option>{/each}
            </select>
          </label>
        </div>
        {#if snapshot?.has_more_activity}<p>Showing only recent activity. Search applies to these entries.</p>{/if}
        {#if visibleActivity.length}
          <ul class="entries">
            {#each visibleActivity as entry}
              <li><div><strong>{entryName(entry)}</strong>{@render changeMeta(entry)}</div></li>
            {/each}
          </ul>
        {:else}<p>{activity.length ? 'No matching activity.' : 'No activity yet.'}</p>{/if}
      {:else if view === 'deleted'}
        {#if snapshot?.has_more_deleted}<p>Only some deleted files are shown.</p>{/if}
        {#if snapshot?.deleted.length}
          <p>Choose a deleted file to view recoverable versions.</p>
          <ul class="entries">
            {#each snapshot.deleted as entry (entry.document_id)}
              <li><button class="file" onclick={() => void openHistory({ label: entryName(entry), request: { action: 'history', documentId: entry.document_id } }, entry)}><strong>{entryName(entry)}</strong>{@render changeMeta(entry)}</button></li>
            {/each}
          </ul>
        {:else}<p>No deleted files.</p>{/if}
      {:else if view === 'history' && historyOf}
        {#if tombstone}<button class="control" onclick={() => void openView('deleted')}>Back to deleted files</button>{/if}
        <h3>{historyOf.label}</h3>
        {#if historyPending}<p role="status">Loading version history…</p>{/if}
        {#if historyError}
          <p class="error" role="alert">{historyError}</p>
          <button class="control" onclick={() => { if (historyOf) void openHistory(historyOf, tombstone); }}>Reload history</button>
        {/if}
        {#if !historyPending && !historyError && !history.length}<p>No versions found.</p>{/if}
        {#if history.length}
          {#if tombstone && (!selectedTombstone || history[0]?.kind !== 'delete' || history[0].revision !== tombstone.revision)}
            <p>This file's sync head changed. Return to Deleted files to review the current state.</p>
          {:else if !tombstone}
            <p>History is read-only for files that are not selected from Deleted files.</p>
          {/if}
          <ul class="entries">
            {#each history as entry}
              <li><div><strong>Revision {entry.revision}</strong>{@render changeMeta(entry, false)}</div>
                {#if selectedTombstone && restoreRequest(selectedTombstone, entry, history)}
                  <button class="control" disabled={!usable || !!restoreChoice} aria-label={`Restore revision ${entry.revision}`} onclick={() => void chooseRestore(entry)}>Restore…</button>
                {/if}
              </li>
            {/each}
          </ul>
        {/if}
        {#if restoreChoice}
          <div class="confirmation" bind:this={confirmation} role="group" aria-labelledby="sync-restore-heading">
            <h3 id="sync-restore-heading">Restore revision {restoreChoice.revision} of {historyOf.label}?</h3>
            <p>This creates a new revision. If the file exists again or its sync head changed, the restore must be rejected.</p>
            <div class="actions">
              <button class="control" disabled={pending === 'restore'} onclick={() => { restoreChoice = undefined; heading?.focus(); }}>Cancel</button>
              <button class="control primary" disabled={!usable || !selectedTombstone || !restoreRequest(selectedTombstone, restoreChoice, history)} onclick={() => void confirmRestore()}>Restore revision</button>
            </div>
          </div>
        {/if}
      {:else if view === 'checkpoints'}
        <p>A checkpoint marks a sequence in sync history. This panel does not roll back a vault.</p>
        <form class="filters" onsubmit={(event) => { event.preventDefault(); void createCheckpoint(); }}>
          <label>Checkpoint name <input bind:value={checkpoint} required /></label>
          <button type="submit" class="control primary" disabled={!usable || snapshot?.phase === 'disabled' || !checkpoint.trim()}>Create checkpoint</button>
        </form>
        {#if snapshot?.checkpoints.length}
          <ul class="entries">
            {#each snapshot.checkpoints as entry}<li><div><strong>{entry.name}</strong> <span>Sequence {entry.sequence}</span></div></li>{/each}
          </ul>
        {:else}<p>No checkpoints yet.</p>{/if}
      {:else if view === 'settings'}
        <p><strong>Synthetic vaults only.</strong> Sync is an opt-in pilot for test data. Do not enable it for real notes or private files.</p>
        {#if enabled}
          <p><strong>Test sync is enabled.</strong> {statusLabel}.</p>
          <button type="button" class="control" disabled={!usable} onclick={() => { synthetic = false; void mutate({ action: 'disable' }); }}>Disable test sync</button>
        {/if}
        {#if snapshot?.phase === 'disabled'}
          <label class="opt-in"><input type="checkbox" bind:checked={synthetic} /> This vault contains only synthetic test data.</label>
          <button class="control primary" disabled={!usable || !synthetic || newExclusions !== storedExclusions}
            onclick={() => { if (synthetic && newExclusions === storedExclusions) void mutate({ action: 'enable' }); }}>Enable test sync</button>
        {/if}
        <h3>Storage usage</h3>
        {#if snapshot?.usage}
          <dl><dt>Live files</dt><dd>{formatBytes(snapshot.usage.live_bytes)}</dd><dt>Retained history</dt><dd>{formatBytes(snapshot.usage.history_bytes)}</dd></dl>
        {:else}<p>Storage usage is not available.</p>{/if}
        <h3>Excluded folders</h3>
        {#if snapshot}
          <form onsubmit={(event) => { event.preventDefault(); void saveExclusions(); }}>
            <label>Vault-relative folder paths, one per line
              <textarea bind:value={exclusions} placeholder="Private&#10;Attachments/Large" rows="4" spellcheck="false"></textarea>
            </label>
            {#if priorExclusions !== storedExclusions}
              <p>Exclusions changed since this form opened. Reload them before saving.</p>
              <button type="button" class="control" onclick={loadExclusions}>Reload exclusions</button>
            {:else}
              <button class="control" type="submit" disabled={!usable || newExclusions === storedExclusions}>Save exclusions</button>
            {/if}
          </form>
        {:else}<p>Exclusions are not available.</p>{/if}
      {/if}
    </div>
  {/if}
</dialog>
{/if}

{#snippet changeMeta(entry: Change, showRevision = true)}
  <small>{changeLabel(entry.kind)}{showRevision ? ` · Revision ${entry.revision}` : ''}{entry.device ? ` · ${entry.device}` : ''}{changeTime(entry.created_at) ? ` · ${changeTime(entry.created_at)}` : ''}</small>
{/snippet}

<style>
  .sync-status { position: absolute; z-index: 5; right: 68px; bottom: 20px; }
  .status-trigger { display: grid; place-items: center; width: 36px; height: 36px; border-radius: 50%; color: var(--muted); }
  .status-trigger[data-phase='synced'], .status-trigger[data-phase='syncing'] { color: var(--teal); }
  .status-trigger[data-phase='attention'] { color: var(--danger); }
  .status-trigger:hover, .status-trigger[aria-expanded='true'] { background: var(--raised); }
  .status-trigger :global(.sync-spin) { animation: spin 1.4s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) { .status-trigger :global(.sync-spin) { animation: none; } }
  .visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
  .sync-panel { position: absolute; bottom: calc(100% + 8px); right: 0; width: min(250px, calc(100vw - 80px)); max-height: calc(100vh - 78px); overflow: auto; padding: 6px; border-radius: 12px; }
  .sync-panel header { padding: 5px 8px 8px; border-bottom: 1px solid var(--line); margin-bottom: 5px; }
  .sync-panel header span { display: block; color: var(--muted); font-size: 11px; }
  .sync-panel p { margin: 6px 8px; }
  .sync-panel button { display: block; width: 100%; text-align: left; padding: 6px 8px; border-radius: 6px; }
  .sync-panel button:enabled:hover, .icon:hover, .file:hover { background: var(--rail-hover); }
  .sync-dialog { padding: 0; width: min(610px, calc(100vw - 32px)); max-height: min(680px, calc(100vh - 40px)); border-radius: 14px; color: var(--ink); background: var(--paper); overflow: auto; }
  .sync-dialog::backdrop { background: rgb(0 0 0 / .44); }
  .dialog-header { position: sticky; top: 0; z-index: 1; background: var(--paper); display: flex; align-items: center; justify-content: space-between; padding: 14px 18px; border-bottom: 1px solid var(--line); }
  .dialog-header h2 { font-size: 16px; margin: 0; }
  .icon { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 6px; }
  .dialog-body { padding: 16px 18px; overflow-wrap: anywhere; }
  .dialog-body h3 { font-size: 13px; margin: 16px 0 6px; }
  p { color: var(--muted); overflow-wrap: anywhere; margin: 0 0 10px; }
  p.error { color: var(--danger); }
  .filters, .actions { display: flex; align-items: end; gap: 8px; flex-wrap: wrap; margin-bottom: 10px; }
  label:not(.opt-in) { display: grid; gap: 4px; color: var(--muted); }
  .filters label:first-child { flex: 1; }
  input:not([type='checkbox']), textarea, select { font: inherit; color: var(--ink); background: var(--inset); border: 1px solid var(--line); border-radius: 6px; min-width: 0; padding: 6px 8px; }
  textarea { resize: vertical; font-family: var(--mono); margin-bottom: 8px; }
  .control { border: 1px solid var(--line); padding: 6px 9px; border-radius: 6px; background: var(--inset); flex: none; }
  .control:enabled:hover, .primary { background: var(--teal-wash); }
  .entries { list-style: none; padding: 0; margin: 8px 0; border-top: 1px solid var(--line); }
  .entries li { display: flex; justify-content: space-between; gap: 8px; align-items: center; border-bottom: 1px solid var(--line); }
  .entries li > div, .file { padding: 8px 4px; min-width: 0; }
  .file { width: 100%; text-align: left; }
  small, .entries span { display: block; color: var(--muted); }
  .confirmation { border: 1px solid var(--line); border-radius: 8px; background: var(--raised); padding: 10px; }
  .confirmation h3 { margin-top: 0; }
  .confirmation .actions { margin: 0; }
  dl { display: grid; grid-template-columns: max-content auto; gap: 4px 12px; margin: 0; }
  dd { margin: 0; }
  .opt-in { display: block; margin-bottom: 8px; }
</style>
