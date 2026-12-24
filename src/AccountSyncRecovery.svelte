<script module lang="ts">
  export type AccountSyncRecoveryProps = {
    root: string;
    onClose: () => void;
    /** Optional notification after a remote receipt. Recovery itself never edits local files. */
    onRestored?: () => void | Promise<void>;
  };
</script>

<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';

  type Item = {
    documentId: string;
    revision: string;
    kind: 'put' | 'delete' | 'restore';
    path: string | null;
    timestamp: number;
  };
  type Page = { items: Item[]; nextAfter: string | null };
  type Preview = { source: Item; tombstone: Item; byteLength: number; text: string | null; restoreToken: string };
  type Failure = { kind: 'error' | 'stale' | 'retry'; message: string };
  type Stage = 'deleted' | 'history' | 'preview' | 'done';
  type Work = 'deleted' | 'history' | 'preview' | 'restore';

  let { root, onClose, onRestored }: AccountSyncRecoveryProps = $props();
  const id = $props.id();
  const labels = { put: 'Saved', delete: 'Deleted', restore: 'Restored' };
  const progress = {
    deleted: 'Loading remote deleted items…', history: 'Loading revision history…',
    preview: 'Loading revision preview…', restore: 'Waiting for the remote restore receipt…',
  };
  let dialog = $state<HTMLDialogElement>();
  let heading = $state<HTMLHeadingElement>();
  let stage = $state<Stage>('deleted');
  let pending = $state<Work>();
  let deleted = $state.raw<Page>();
  let history = $state.raw<Page>();
  let selected = $state.raw<Item>();
  let preview = $state.raw<Preview>();
  let restored = $state.raw<Item>();
  let error = $state.raw<Failure>();
  let confirmed = $state(false);
  let restoreSent = $state(false);
  let closed = false;
  let epoch = 0;

  $effect(() => {
    if (!closed && dialog && !dialog.open) dialog.showModal();
  });

  $effect(() => {
    const scope = root;
    untrack(() => {
      stage = 'deleted';
      pending = undefined;
      deleted = history = selected = preview = restored = undefined;
      error = undefined;
      confirmed = restoreSent = false;
      void loadDeleted(undefined, scope);
    });
    return () => { epoch++; };
  });

  function failure(reason: unknown): Failure {
    if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string') {
      const kind = 'kind' in reason && (reason.kind === 'stale' || reason.kind === 'retry') ? reason.kind : 'error';
      return { kind, message: reason.message };
    }
    return { kind: 'error', message: typeof reason === 'string' ? reason : 'The recovery request failed.' };
  }

  function dismiss() {
    if (pending === 'restore' || closed) return;
    closed = true;
    epoch++;
    dialog?.close();
    onClose();
  }

  async function show(next: Stage) {
    stage = next;
    await tick();
    if (!closed && stage === next) heading?.focus();
  }

  async function work<T>(action: Work, command: string, args: Record<string, unknown>, apply: (result: T) => void, scope = root) {
    if (pending || closed || root !== scope) return;
    const request = ++epoch;
    const current = () => !closed && request === epoch && root === scope;
    pending = action;
    error = undefined;
    try {
      const result = await invoke<T>(command, { ...args, root: scope });
      if (current()) apply(result);
    } catch (reason) {
      if (current()) error = failure(reason);
    } finally {
      if (current()) pending = undefined;
    }
  }

  function loadDeleted(after?: string, scope = root) {
    return work<Page>('deleted', 'account_sync_recovery_deleted', { after }, result => {
      deleted = result;
      selected = history = preview = undefined;
      restoreSent = confirmed = false;
      void show('deleted');
    }, scope);
  }

  function itemArgs(item: Item) { return { documentId: item.documentId, expectedHead: item.revision }; }

  function loadHistory(item: Item, after?: string) {
    return work<Page>('history', 'account_sync_recovery_history', { item: itemArgs(item), after }, result => {
      selected = item;
      history = result;
      preview = undefined;
      restoreSent = confirmed = false;
      void show('history');
    });
  }

  function loadPreview(source: Item) {
    if (!selected) return;
    return work<Preview>('preview', 'account_sync_recovery_preview', {
      item: itemArgs(selected), sourceRevision: source.revision,
    }, result => {
      preview = result;
      confirmed = restoreSent = false;
      void show('preview');
    });
  }

  function backToHistory() {
    error = undefined;
    preview = undefined;
    confirmed = restoreSent = false;
    void show('history');
  }

  function restore() {
    if (!preview || !confirmed || pending || closed || (restoreSent && error?.kind !== 'retry')) return;
    restoreSent = true;
    return work<Item>('restore', 'account_sync_recovery_restore', { restoreToken: preview.restoreToken }, result => {
      restored = result;
      preview = undefined;
      confirmed = restoreSent = false;
      void show('done');
      // A failure in a caller's sync scheduling cannot turn a remote receipt into a failed restore.
      void Promise.resolve().then(() => onRestored?.()).catch(() => {});
    });
  }

  function time(item: Item) {
    const date = new Date(item.timestamp);
    return Number.isFinite(date.getTime()) ? date.toLocaleString() : 'Time unavailable';
  }
</script>

<dialog bind:this={dialog} aria-labelledby={`${id}-heading`} oncancel={event => { event.preventDefault(); dismiss(); }}>
  <div class="top">
    <h2 id={`${id}-heading`} tabindex="-1" bind:this={heading}>Account sync recovery</h2>
    <button type="button" onclick={dismiss} disabled={pending === 'restore'}>Close</button>
  </div>
  {#if pending}<p role="status">{progress[pending]}</p>{/if}
  {#if error}<p class="error" role="alert">{error.message}</p>{/if}

  {#if stage === 'deleted'}
    <p>Browse deleted items in this vault’s remote history. Recovery changes the remote vault only; local files update through normal sync.</p>
    <div class="top">
      <h3>Deleted items</h3>
      <button type="button" onclick={() => loadDeleted()} disabled={!!pending}>Refresh</button>
    </div>
    {#if deleted?.items.length}
      <ul>
        {#each deleted.items as item (item.documentId)}
          <li>
            <div class="entry">
              <strong><bdi>{item.path ?? item.documentId}</bdi></strong>
              <small>Deleted {time(item)} · Revision {item.revision}</small>
            </div>
            <button type="button" aria-label={`History for ${item.path ?? item.documentId}`} onclick={() => loadHistory(item)} disabled={!!pending}>History</button>
          </li>
        {/each}
      </ul>
      {#if deleted.nextAfter}
        {@const next = deleted.nextAfter}
        <button type="button" onclick={() => loadDeleted(next)} disabled={!!pending}>Next deleted items</button>
      {/if}
    {:else if deleted}
      <p>No remote deleted items on this page.</p>
    {/if}
  {:else if stage === 'history' && selected}
    {@const item = selected}
    <h3>Revision history: <bdi>{item.path ?? item.documentId}</bdi></h3>
    <p>Revisions are listed oldest first. Preview an earlier saved version to restore it.</p>
    <button type="button" onclick={() => loadDeleted()} disabled={!!pending}>Back to deleted items</button>
    {#if history?.items.length}
      <ul>
        {#each history.items as source (source.revision)}
          <li>
            <div class="entry">
              <strong>Revision {source.revision} · {labels[source.kind]}</strong>
              <small>{time(source)}{#if source.path} · <bdi>{source.path}</bdi>{/if}</small>
            </div>
            {#if source.kind !== 'delete'}
              <button type="button" aria-label={`Preview revision ${source.revision}`} onclick={() => loadPreview(source)} disabled={!!pending || error?.kind === 'stale'}>Preview</button>
            {/if}
          </li>
        {/each}
      </ul>
      {#if history.nextAfter}
        {@const next = history.nextAfter}
        <button type="button" onclick={() => loadHistory(item, next)} disabled={!!pending || error?.kind === 'stale'}>Next revisions</button>
      {/if}
    {:else}
      <p>No revisions on this page.</p>
    {/if}
  {:else if stage === 'preview' && preview}
    <h3>Preview revision {preview.source.revision}</h3>
    <p>{time(preview.source)} · {preview.byteLength.toLocaleString()} bytes{#if preview.source.path} · <bdi>{preview.source.path}</bdi>{/if}</p>
    {#if preview.text === null}
      <p>This revision is not plain text. Its contents cannot be shown here.</p>
    {:else if preview.text === ''}
      <p>This revision is empty.</p>
    {:else}
      <textarea aria-label="Read-only revision text" readonly rows="10" value={preview.text}></textarea>
    {/if}
    <p>Restoring adds a new remote revision for <strong><bdi>{preview.tombstone.path ?? preview.tombstone.documentId}</bdi></strong>. It keeps the path at deletion, preserves history, and does not change local files until normal sync. The restore will not overwrite a newer remote version.</p>
    <label class="confirm"><input type="checkbox" bind:checked={confirmed} disabled={!!pending || (restoreSent && error?.kind !== 'retry')} /> Restore revision {preview.source.revision} to this remote vault.</label>
    <div class="actions">
      {#if error?.kind === 'stale'}
        <button type="button" onclick={() => loadDeleted()} disabled={!!pending}>Reload Deleted items</button>
      {:else}
        <button type="button" onclick={backToHistory} disabled={!!pending}>Back to history</button>
        <button type="button" onclick={restore} disabled={!confirmed || !!pending || (restoreSent && error?.kind !== 'retry')}>
          {restoreSent && error?.kind === 'retry' ? 'Retry same restore' : 'Restore remote revision'}
        </button>
      {/if}
    </div>
  {:else if stage === 'done' && restored}
    <h3>Restored remotely</h3>
    <p role="status"><strong><bdi>{restored.path ?? restored.documentId}</bdi></strong> was restored as remote revision {restored.revision}. Local changes will arrive through normal sync.</p>
    <button type="button" onclick={() => loadDeleted()} disabled={!!pending}>Back to deleted items</button>
  {/if}
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(42rem, calc(100vw - 2rem));
    max-height: calc(100vh - 2rem);
    padding: 1.25rem;
    border: 1px solid color-mix(in srgb, currentColor 24%, transparent);
    border-radius: 0.9rem;
    background: Canvas;
    color: CanvasText;
    overflow: auto;
  }
  dialog::backdrop { background: rgb(0 0 0 / 44%); }
  .top, .actions, li { display: flex; align-items: center; gap: 0.75rem; }
  .top, li { justify-content: space-between; }
  .actions { margin-top: 0.75rem; flex-wrap: wrap; }
  h2, h3 { margin: 0; overflow-wrap: anywhere; }
  p, small, strong { overflow-wrap: anywhere; }
  ul { list-style: none; padding: 0; }
  li { border-top: 1px solid color-mix(in srgb, currentColor 18%, transparent); padding: 0.65rem 0; }
  .entry { display: grid; min-width: 0; gap: 0.25rem; }
  .confirm { display: flex; align-items: baseline; gap: 0.5rem; }
  button { flex-shrink: 0; padding: 0.45rem 0.65rem; }
  textarea {
    box-sizing: border-box;
    width: 100%;
    max-height: 16rem;
    padding: 0.75rem;
    background: color-mix(in srgb, currentColor 7%, transparent);
    color: inherit;
    font-family: monospace;
    resize: vertical;
  }
  .error { border-inline-start: 3px solid currentColor; padding-inline-start: 0.65rem; }
</style>
