<script module lang="ts">
  export type EncryptedSyncSetupProps = {
    root: string | null;
    beforeCreate?: (root: string) => boolean | Promise<boolean>;
    onRecovered?: (root: string) => void | Promise<void>;
    onEnrolled?: (root: string) => void;
  };
</script>

<script lang="ts">
  import { encryptedSyncNative, type EncryptedSyncStatus } from './encrypted-sync-native';

  let { root, beforeCreate, onRecovered, onEnrolled }: EncryptedSyncSetupProps = $props();
  const headingId = $props.id();
  type Action = 'create' | 'recover' | 'reveal';
  type View = { root: string | null; status?: EncryptedSyncStatus; statusFailed?: boolean };
  const working: Record<Action, string> = {
    create: 'Setting up encrypted sync…',
    recover: 'Waiting for native recovery…',
    reveal: 'Waiting for the recovery code dialog…',
  };
  const failures: Record<Action, string> = {
    create: 'Could not complete encrypted sync setup. Check your account and try again.',
    recover: 'Could not complete recovery. Check your account, recovery code, and destination, then try again.',
    reveal: 'Could not show the recovery code on this device.',
  };
  let view = $state.raw<View>();
  let refresh = $state(0);
  let pending = $state<Action>();
  let confirmed = $state(false);
  let notice = $state('');
  let error = $state('');
  let scopeToken: symbol | undefined;
  const active = $derived(view && view.root === root ? view : undefined);

  $effect(() => {
    const scope = root;
    // Retry from a clean capability and status check.
    void refresh;
    const token = scopeToken = Symbol();
    const current = () => token === scopeToken && root === scope;
    view = undefined;
    confirmed = false;
    notice = error = '';
    void (async () => {
      if (!(await encryptedSyncNative.supported()) || !current()) return;
      view = { root: scope };
      if (!scope) return;
      try {
        const status = await encryptedSyncNative.status(scope);
        if (current()) view = { root: scope, status };
      } catch {
        if (current()) view = { root: scope, statusFailed: true };
      }
    })();
    return () => { scopeToken = undefined; };
  });

  async function perform(action: Action) {
    const startingView = active;
    if (!startingView || pending) return;
    const scope = startingView.root;
    if (action !== 'recover' && (!scope || !startingView.status)) return;
    if (action === 'recover' && scope && !startingView.status) return;
    if (action === 'create' && (!confirmed || startingView.status === 'enrolled')) return;
    if (action === 'reveal' && startingView.status !== 'enrolled') return;

    const token = scopeToken;
    const current = () => token === scopeToken && scope === root;
    pending = action;
    notice = error = '';
    let attemptedCreate = false;
    try {
      if (action === 'create' && scope) {
        const saved = await beforeCreate?.(scope);
        if (!current()) return;
        if (saved === false) {
          error = 'Save pending edits before setting up encrypted sync.';
          return;
        }
        attemptedCreate = true;
        const result = await encryptedSyncNative.createOrResume(scope);
        if (current()) {
          notice = result === 'cancelled' ? 'Setup cancelled.' : 'Encrypted sync setup completed.';
          if (result === 'completed') onEnrolled?.(scope);
        }
      } else if (action === 'recover') {
        const result = await encryptedSyncNative.recover(scope);
        if (!current()) return;
        if (result === 'cancelled') notice = 'Recovery cancelled.';
        else {
          notice = 'Recovery completed in a new folder.';
          if (onRecovered) {
            try { await onRecovered(result.openedRoot); }
            catch {
              if (current()) error = 'Could not open the recovered vault. Open the new folder as a vault from Settings.';
            }
          } else notice += ' Open the new folder as a vault from Settings.';
        }
      } else if (action === 'reveal' && scope) {
        await encryptedSyncNative.revealRecoveryCode(scope);
      }
    } catch {
      if (current()) error = failures[action];
    } finally {
      // A failure can still leave a durable pending enrollment. Recheck before
      // letting the user try again; never assume the operation left no state.
      if (attemptedCreate && scope && current()) {
        try {
          const status = await encryptedSyncNative.status(scope);
          if (current()) view = { root: scope, status };
        } catch {
          if (current()) view = { root: scope, statusFailed: true };
        }
        if (current()) confirmed = false;
      }
      pending = undefined;
    }
  }
</script>

{#if active}
  <section class="encrypted-setup" aria-labelledby={headingId}>
    <h3 id={headingId}>Encrypted Writeback Sync</h3>
    <p>Files are encrypted on this device before they’re uploaded. Hidden files and folders, such as <code>.obsidian</code>, aren’t synced.</p>

    {#if !active.root}
      <p>Open a vault to sync it, or recover an existing one.</p>
      <div class="actions"><button type="button" disabled={!!pending} onclick={() => perform('recover')}>Recover to a new folder…</button></div>
    {:else if active.statusFailed}
      <p role="alert">Could not check encrypted sync status for this folder.</p>
      <div class="actions"><button type="button" disabled={!!pending} onclick={() => refresh++}>Check status again</button></div>
    {:else if !active.status}
      <p role="status">Checking encrypted sync status…</p>
    {:else}
      <div class="setup-card">
        <p class="path">{active.root}</p>
        {#if active.status === 'enrolled'}
          <p>Encrypted sync is on. Save the recovery code outside this vault; you’ll need it to recover on another device.</p>
          <div class="actions">
            <button type="button" disabled={!!pending} onclick={() => perform('reveal')}>Show recovery code…</button>
          </div>
        {:else}
          {#if active.status === 'pending'}
            <p>Setup is incomplete.</p>
          {/if}
          <label><input type="checkbox" bind:checked={confirmed} disabled={!!pending} /> I have a separate backup, and no other sync service uses this folder.</label>
          <div class="actions">
            <button type="button" class="primary" disabled={!!pending || !confirmed} onclick={() => perform('create')}>
              {active.status === 'pending' ? 'Resume encrypted setup' : 'Set up encrypted sync'}
            </button>
          </div>
        {/if}
      </div>
      <div class="setup-card">
        <h4>Recover another vault</h4>
        <p>You’ll need its recovery code. The current vault isn’t changed.</p>
        <div class="actions"><button type="button" disabled={!!pending} onclick={() => perform('recover')}>Recover to a new folder…</button></div>
      </div>
    {/if}

    <div role="status">{pending ? working[pending] : notice}</div>
    <div class="error" role="alert">{error}</div>
  </section>
{/if}

<style>
  .encrypted-setup { display: grid; gap: 12px; color: var(--ink); font-size: 13px; }
  h3, h4, p { margin: 0; overflow-wrap: anywhere; }
  h3 { font-size: 15px; }
  h4 { font-size: 13px; }
  p, [role='status'] { color: var(--muted); line-height: 1.5; }
  .setup-card { display: grid; gap: 8px; padding-top: 12px; border-top: 1px solid var(--line); }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; }
  .path { font-family: var(--mono); }
  label { display: flex; align-items: baseline; gap: 6px; }
  input { margin-inline-start: 0; }
  button { font: inherit; color: var(--ink); background: var(--rail-control); border: 1px solid var(--line); border-radius: 8px; min-height: 30px; padding: 5px 10px; cursor: pointer; }
  button.primary { color: var(--teal); background: var(--teal-wash); border-color: var(--ring); }
  button:hover:not(:disabled) { background: var(--teal-wash); }
  button:disabled { opacity: .6; cursor: default; }
  :is(button, input):focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
  .error { color: var(--danger); }
  div[role='status']:empty, .error:empty { margin-top: -12px; }
</style>
