<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { CloudDownload, CloudUpload, FolderOpen } from 'lucide-svelte';
  import { downloadDestination, downloadFolderKind, newVaultFolderName, onboardingError } from './sync-onboarding';
  import type { CreateVaultRequest, DownloadDestination, RemoteVault, SyncOnboardingProps } from './sync-onboarding';

  let { account, activeVault, allowExistingFolder = true, copyOnly = false, onSignIn, onSignOut, onListVaults, onChooseFolder, onDownload, onOpenDownloaded, onCreate }: SyncOnboardingProps = $props();
  const id = $props.id();
  const labels = {
    signIn: 'Waiting for browser sign-in…', signOut: 'Signing out…', folder: 'Waiting for the folder picker…',
    download: 'Downloading vault…', create: 'Creating and uploading vault…',
  } as const;
  type Action = keyof typeof labels;
  type Step = { kind: 'home' } | { kind: 'download'; vault: RemoteVault } | { kind: 'create' }
    | { kind: 'confirm'; request: CreateVaultRequest } | { kind: 'success'; action: 'download' | 'create'; message: string; root?: string };

  let step = $state.raw<Step>({ kind: 'home' });
  let preferredFolderKind = $state<DownloadDestination['kind']>('existing');
  let selectedFolder = $state.raw<{ kind: DownloadDestination['kind']; path: string }>();
  let folderName = $state('');
  let remoteName = $state('');
  let vaults = $state.raw<readonly RemoteVault[]>();
  let catalogError = $state('');
  let catalog = $state.raw<AbortController>();
  let operation = $state.raw<{ action: Action; controller: AbortController }>();
  let cancellationRequested = $state(false);
  let failure = $state.raw<{ action: Action; message: string }>();
  let announcement = $state('');
  let opening = $state(false);
  let openError = $state('');
  let heading = $state<HTMLHeadingElement>();
  let actionHeading = $state<HTMLHeadingElement>();
  let stopButton = $state<HTMLButtonElement>();
  const folderKind = $derived(downloadFolderKind(preferredFolderKind, allowExistingFolder));
  const folder = $derived(selectedFolder?.kind === folderKind ? selectedFolder.path : '');
  const invalidFolderName = $derived(!!folderName.trim() && !newVaultFolderName(folderName));

  const destination = $derived(downloadDestination(folderKind, folder, folderName));
  const validSource = $derived(step.kind === 'confirm' && step.request.source.root === activeVault?.root);
  const progress = $derived(operation ? (cancellationRequested ? 'Cancellation requested…' : labels[operation.action])
    : catalog ? 'Loading remote vaults…' : announcement);

  // Changing sessions discards the old catalog and any unfinished setup for that session.
  $effect(() => {
    const session = account;
    const list = onListVaults;
    untrack(() => {
      step = { kind: 'home' };
      failure = undefined;
      announcement = '';
      if (operation && operation.action !== 'signIn' && operation.action !== 'signOut') {
        operation.controller.abort();
        operation = undefined;
        cancellationRequested = false;
      }
      if (session && list) void refreshCatalog(list, session);
      else {
        catalog?.abort();
        catalog = undefined;
        vaults = undefined;
        catalogError = '';
      }
    });
  });

  onDestroy(() => {
    catalog?.abort();
    operation?.controller.abort();
    catalog = operation = undefined;
  });

  async function refreshCatalog(list = onListVaults, session = account) {
    if (!list || !session) return;
    catalog?.abort();
    const controller = new AbortController();
    catalog = controller;
    catalogError = '';
    vaults = undefined;
    const isCurrent = () => catalog === controller && account === session;
    try {
      const entries = await list(controller.signal);
      if (isCurrent()) vaults = entries;
    } catch (error) {
      if (isCurrent()) catalogError = onboardingError(error, 'Could not load remote vaults. Check the connection and try again.');
    } finally {
      if (catalog === controller) catalog = undefined;
    }
  }

  async function show(next: Step, message = '') {
    step = next;
    failure = undefined;
    announcement = message;
    await tick();
    if (step === next) (next.kind === 'home' ? heading : actionHeading)?.focus();
  }

  async function run<T>(action: Action, work: (signal: AbortSignal) => Promise<T>, fallback: string,
    finish: (result: T) => void = () => {}) {
    if (operation) return;
    const controller = new AbortController();
    const trigger = typeof document === 'undefined' ? null : document.activeElement;
    const startedStep = step;
    const startedAccount = account;
    const auth = action === 'signIn' || action === 'signOut';
    operation = { action, controller };
    cancellationRequested = false;
    failure = undefined;
    announcement = '';
    void tick().then(() => { if (operation?.controller === controller) stopButton?.focus(); });
    const current = () => operation?.controller === controller
      && (auth || account === startedAccount);
    try {
      const result = await work(controller.signal);
      if (current()) finish(result);
    } catch (error) {
      if (current()) {
        if (controller.signal.aborted && error instanceof Error && error.name === 'AbortError') announcement = 'Action cancelled.';
        else failure = { action, message: onboardingError(error, fallback) };
      }
    } finally {
      if (operation?.controller === controller) {
        const restoreFocus = document.activeElement === stopButton || document.activeElement === document.body;
        operation = undefined;
        cancellationRequested = false;
        if (restoreFocus && (auth || step === startedStep)) {
          await tick();
          if (!operation && (auth || step === startedStep)) {
            (trigger instanceof HTMLElement && trigger.isConnected ? trigger : heading)?.focus();
          }
        }
      }
    }
  }

  function stop() {
    if (!operation || cancellationRequested) return;
    cancellationRequested = true;
    operation.controller.abort();
  }

  function signIn() {
    if (onSignIn && !account) void run('signIn', onSignIn, 'Could not complete browser sign-in. Try again.');
  }

  function signOut() {
    if (onSignOut) void run('signOut', onSignOut, 'Could not sign out. Try again.');
  }

  function startDownload(vault: RemoteVault) {
    selectedFolder = undefined;
    folderName = '';
    preferredFolderKind = 'existing';
    void show({ kind: 'download', vault });
  }

  function chooseFolder() {
    if (!onChooseFolder) return;
    const kind = folderKind;
    void run('folder', onChooseFolder, 'Could not open the folder picker. Try choosing a folder again.', path => {
      if (path) selectedFolder = { kind, path };
      else announcement = 'No folder selected.';
    });
  }

  function download(event: SubmitEvent) {
    event.preventDefault();
    if (step.kind !== 'download' || !destination || !onDownload) return;
    const request = { vault: step.vault, destination };
    const callback = onDownload;
    void run('download', signal => callback(request, signal), 'Could not download the vault. Check the connection and destination, then try again.', root => {
      openError = '';
      void show({ kind: 'success', action: 'download', root: root || undefined,
        message: !copyOnly && root ? `“${request.vault.name}” is downloaded. Open it to start syncing on this device.` : `A copy of “${request.vault.name}” was downloaded to the selected location.` });
    });
  }

  async function openDownloaded(root: string) {
    if (opening || !onOpenDownloaded) return;
    openError = '';
    opening = true;
    try { await onOpenDownloaded(root); }
    catch (error) { openError = onboardingError(error, 'Could not open the vault. The download is still on disk.'); }
    finally { opening = false; }
  }

  function startCreate() {
    if (copyOnly || !activeVault) return;
    remoteName = activeVault.name;
    void show({ kind: 'create' });
  }

  function reviewCreate(event: SubmitEvent) {
    event.preventDefault();
    if (copyOnly || !activeVault || !onCreate || !remoteName.trim() || operation) return;
    void show({ kind: 'confirm', request: { source: { root: activeVault.root, name: activeVault.name }, name: remoteName.trim() } });
  }

  function create() {
    if (copyOnly || step.kind !== 'confirm' || !validSource || !onCreate) return;
    const request = step.request;
    const callback = onCreate;
    void run('create', signal => callback(request, signal), 'Could not create and upload the vault. Check the connection and try again.', () => {
      void show({ kind: 'success', action: 'create', message: `“${request.name}” was created. Watch the sync status for upload progress.` });
      void refreshCatalog();
    });
  }
</script>

<section class="onboarding" aria-labelledby={id}>
  <h3 {id} tabindex="-1" bind:this={heading}>{copyOnly ? 'Download a vault copy' : 'Set up Sync'}</h3>
  {#if !account}
    <p>Sign in with your provider in your browser to find your remote vaults.</p>
    <div class="actions"><button class="primary" type="button" disabled={!!operation || !onSignIn} onclick={signIn}>{failure?.action === 'signIn' ? 'Retry browser sign-in' : 'Sign in with browser'}</button></div>
    {#if !onSignIn}<p class="hint">Account sign-in is not available in this build.</p>{/if}
  {:else}
    <div class="row account">
      <strong>Signed in as {account.label}</strong>
      {#if onSignOut}<button type="button" disabled={!!operation} onclick={signOut}>{failure?.action === 'signOut' ? 'Retry sign-out' : 'Sign out'}</button>{/if}
    </div>
    {#if step.kind === 'home' || (copyOnly && (step.kind === 'create' || step.kind === 'confirm'))}
      <div class="card">
        <div class="row">
          <h4>Remote vaults</h4>
          {#if onListVaults && !catalogError}<button type="button" disabled={!!catalog || !!operation} onclick={() => refreshCatalog()}>Refresh</button>{/if}
        </div>
        {#if !onListVaults}
          <p>Remote vaults are not available in this build.</p>
        {:else if catalogError}
          <p class="error" role="alert">{catalogError}</p>
          <button type="button" disabled={!!operation} onclick={() => refreshCatalog()}>Retry loading vaults</button>
        {:else if vaults?.length}
          <p>Download a copy of a remote vault to {allowExistingFolder ? 'a new or empty' : 'a new'} folder on this device.</p>
          {#if copyOnly}<p class="hint">This is a one-time download. Changes will not sync between this copy and the remote vault.</p>{/if}
          {#if !onDownload || !onChooseFolder}<p class="hint">Vault download is not available in this build.</p>{/if}
          <ul class="vaults">
            {#each vaults as vault (vault.id)}
              <li class="row">
                <strong>{vault.name}</strong>
                <button type="button" aria-label={`Download a copy of ${vault.name}`} disabled={!!operation || !onDownload || !onChooseFolder} onclick={() => startDownload(vault)}><CloudDownload size={15} aria-hidden="true" /> Download copy</button>
              </li>
            {/each}
          </ul>
        {:else if catalog}
          <p>Checking this account for remote vaults…</p>
        {:else if vaults}
          <p>This account does not have any remote vaults yet.</p>
        {/if}
      </div>
      {#if !copyOnly}
        <div class="card">
          <h4>Create a remote vault</h4>
          {#if activeVault}
            <p>Upload the active local vault, <strong>{activeVault.name}</strong>, to a new remote vault so you can download it on another device.</p>
          {:else}
            <p>Open a local vault to create a remote vault from it.</p>
          {/if}
          {#if !onCreate}<p class="hint">Remote vault creation is not available in this build.</p>{/if}
          <button type="button" disabled={!!operation || !activeVault || !onCreate} onclick={startCreate}><CloudUpload size={15} aria-hidden="true" /> Set up remote vault</button>
        </div>
      {/if}
    {:else if step.kind === 'download'}
      <div class="card">
        <h4 tabindex="-1" bind:this={actionHeading}>Download a copy of {step.vault.name}</h4>
        <p>{allowExistingFolder ? 'Choose an empty local folder or create a new one. Writeback will not merge this download into an existing vault.' : 'Choose a parent folder and name the new folder where Writeback will save the copy.'}</p>
        {#if copyOnly}<p class="hint">This download does not enable ongoing sync.</p>{/if}
        <form onsubmit={download}>
          <fieldset disabled={!!operation}>
            {#if allowExistingFolder}
              <label for={`${id}-destination`}>Destination</label>
              <select id={`${id}-destination`} bind:value={preferredFolderKind} onchange={() => { selectedFolder = undefined; failure = undefined; announcement = ''; }}>
                <option value="existing">Use an existing empty folder</option>
                <option value="new">Create a new folder</option>
              </select>
            {/if}
            <div class="row path">
              <span>{folder || (folderKind === 'existing' ? 'No empty folder chosen' : 'No parent folder chosen')}</span>
              <button type="button" disabled={!onChooseFolder} onclick={chooseFolder}><FolderOpen size={15} aria-hidden="true" /> {folderKind === 'existing' ? 'Choose empty folder…' : 'Choose parent folder…'}</button>
            </div>
            {#if folderKind === 'new'}
              <label for={`${id}-new-folder`}>New folder name</label>
              <input id={`${id}-new-folder`} bind:value={folderName} required aria-invalid={invalidFolderName || undefined} aria-describedby={`${id}-folder-hint`} />
              <p id={`${id}-folder-hint`} class:error={invalidFolderName} class="hint">{invalidFolderName ? 'This name cannot be used for a folder. Try a different name.' : 'Enter a folder name, not a path.'}</p>
            {/if}
            <div class="actions">
              <button type="button" onclick={() => show({ kind: 'home' })}>Cancel</button>
              <button class="primary" type="submit" disabled={!onDownload || !destination}>{failure?.action === 'download' ? 'Retry download' : 'Download copy'}</button>
            </div>
          </fieldset>
        </form>
      </div>
    {:else if step.kind === 'create' && !copyOnly}
      <div class="card">
        <h4 tabindex="-1" bind:this={actionHeading}>Create a remote vault</h4>
        <p>{activeVault ? `Name the remote vault for the active local vault, “${activeVault.name}”.` : 'Open a local vault first.'}</p>
        <form onsubmit={reviewCreate}>
          <fieldset disabled={!!operation}>
            <label for={`${id}-remote-name`}>Remote vault name</label>
            <input id={`${id}-remote-name`} bind:value={remoteName} required />
            <div class="actions">
              <button type="button" onclick={() => show({ kind: 'home' })}>Cancel setup</button>
              <button class="primary" type="submit" disabled={!activeVault || !onCreate || !remoteName.trim()}>Review upload</button>
            </div>
          </fieldset>
        </form>
      </div>
    {:else if step.kind === 'confirm' && !copyOnly}
      <div class="card">
        <h4 tabindex="-1" bind:this={actionHeading}>Confirm vault upload</h4>
        <p>Writeback will upload files from <strong>{step.request.source.name}</strong> to a new remote vault named <strong>{step.request.name}</strong>.</p>
        <p class="path">Local folder: {step.request.source.root}</p>
        <p>Continue only if you intend to send these files to your signed-in provider account.</p>
        {#if !validSource}<p class="error" role="alert">The active vault changed. Go back and review the new source before uploading.</p>{/if}
        <div class="actions">
          <button type="button" disabled={!!operation} onclick={() => show({ kind: 'home' })}>Cancel setup</button>
          <button type="button" disabled={!!operation} onclick={() => show({ kind: 'create' })}>Back</button>
          <button class="primary" type="button" disabled={!!operation || !onCreate || !validSource} onclick={create}>{failure?.action === 'create' ? 'Retry upload' : 'Create and upload vault'}</button>
        </div>
      </div>
    {:else if step.kind === 'success'}
      <div class="card">
        <h4 tabindex="-1" bind:this={actionHeading}>{step.action === 'download' ? 'Download complete' : 'Remote vault created'}</h4>
        <p>{step.message}</p>
        {#if !copyOnly && step.root && onOpenDownloaded}
          {@const root = step.root}
          <button class="primary" type="button" disabled={opening} onclick={() => void openDownloaded(root)}>{opening ? 'Opening…' : 'Open synced vault'}</button>
          {#if openError}<p class="error" role="alert">{openError}</p>{/if}
        {/if}
        <button type="button" disabled={!!operation || opening} onclick={() => show({ kind: 'home' })}>Done</button>
      </div>
    {/if}
  {/if}
  <div class="feedback" class:empty={!progress && !operation}>
    <div role="status">{progress}</div>
    {#if operation}<button bind:this={stopButton} type="button" aria-disabled={cancellationRequested} onclick={stop}>Cancel {operation.action === 'folder' ? 'folder selection' : operation.action === 'create' ? 'upload' : operation.action === 'signIn' ? 'sign-in' : operation.action === 'signOut' ? 'sign-out' : 'download'}</button>{/if}
  </div>
  <div class="error" role="alert">{failure?.message ?? ''}</div>
</section>

<style>
  .onboarding { display: grid; gap: 12px; color: var(--ink); font-size: 13px; }
  h3, h4, p { margin: 0; overflow-wrap: anywhere; }
  h3 { font-size: 15px; }
  h4 { font-size: 13px; }
  p, .feedback { color: var(--muted); line-height: 1.5; }
  p strong { color: var(--ink); }
  .card, .account { padding: 12px; border: 1px solid var(--line); border-radius: 10px; }
  .card { display: grid; gap: 10px; justify-items: start; }
  .row, .actions, .feedback { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
  .row { justify-content: space-between; width: 100%; }
  .row > :first-child { min-width: 0; overflow-wrap: anywhere; }
  .actions { margin-top: 4px; }
  .path { font-family: var(--mono); overflow-wrap: anywhere; }
  .hint { font-size: 12px; }
  .error { color: var(--danger); }
  .feedback.empty, .error:empty { margin-top: -12px; }
  .vaults { display: grid; width: 100%; list-style: none; margin: 0; padding: 0; }
  .vaults li { padding: 8px 0; border-top: 1px solid var(--line); }
  form { width: 100%; }
  fieldset { display: grid; gap: 8px; border: 0; margin: 0; padding: 0; min-width: 0; }
  label { font-weight: 600; }
  button, input, select { font: inherit; color: var(--ink); background: var(--rail-control); border: 1px solid var(--line); border-radius: 8px; min-height: 30px; padding: 5px 10px; }
  input, select { box-sizing: border-box; width: 100%; min-width: 0; }
  button { display: inline-flex; gap: 6px; align-items: center; cursor: pointer; }
  button.primary { color: var(--teal); background: var(--teal-wash); border-color: var(--ring); }
  button:hover:not(:disabled, [aria-disabled='true']) { background: var(--teal-wash); }
  button:disabled, button[aria-disabled='true'], input:disabled { opacity: .6; cursor: default; }
  :is(button, input, select, h3, h4):focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
</style>
