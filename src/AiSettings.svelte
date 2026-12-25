<script lang="ts">
  import { onDestroy } from 'svelte';
  import { aiProviders, copilot, type AiProfile, type AiProvider, type AiSettings } from './ai-settings';
  import { desktop } from './native';

  type Props = {
    current: AiSettings;
    keySet: boolean;
    savedOnDevice: boolean;
    mod: string;
    issue: string;
    profileFor: (provider: AiProvider) => AiProfile;
    onApply: (settings: AiSettings, key: string, storage: 'session' | 'remember' | 'forget') => Promise<boolean>;
    onTest: (settings: AiSettings, key: string) => Promise<string | null>;
    onCopilotStatus: (authorized: boolean) => void;
  };
  let { current, keySet, savedOnDevice, mod, issue, profileFor, onApply, onTest, onCopilotStatus }: Props = $props();
  const initial = () => ({ ...current });
  let draft = $state(initial());
  let apiKey = $state('');
  let remember = $state(true);
  let message = $state('');
  let busy = $state(false);
  let testing = $state(false);
  let account = $state<Awaited<ReturnType<typeof copilot.status>>>({ state: 'stopped' });
  let checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const provider = $derived(aiProviders[draft.provider]);
  const savedKeyMatches = $derived(keySet && draft.provider === current.provider && draft.endpoint.trim() === current.endpoint);
  const destination = $derived(draft.provider !== 'copilot' && draft.endpoint.trim() || provider.label);
  const pending = $derived(account.state === 'pending');

  const locked = $derived(busy || testing);
  const canTest = $derived(draft.provider === 'copilot' ? account.state === 'authorized' : !provider.keyRequired || !!apiKey.trim() || savedKeyMatches);
  const changed = $derived(!!apiKey.trim() || draft.mode !== current.mode || draft.provider !== current.provider
    || draft.endpoint.trim() !== current.endpoint.trim() || draft.model.trim() !== current.model.trim());

  // Off stops sending notes at once. Anything that starts or redirects sending waits for Save.
  async function selectMode(mode: AiSettings['mode']) {
    draft.mode = mode;
    message = '';
    if (mode !== 'off' || current.mode === 'off') return;
    busy = true;
    try { await onApply({ ...current, mode: 'off' }, '', 'session'); message = 'Suggestions are off.'; }
    catch (reason) { draft.mode = current.mode; message = String(reason); }
    finally { busy = false; }
  }

  function discard() { draft = initial(); apiKey = ''; message = ''; }

  function updateAccount(value: typeof account) {
    if (disposed) return;
    account = value.state === 'pending' && account.state === 'pending' ? { ...account, ...value } : value;
    onCopilotStatus(value.state === 'authorized');
  }

  $effect(() => {
    if (draft.provider === 'copilot') void copilot.status().then(updateAccount).catch(() => {});
  });

  onDestroy(() => { disposed = true; clearTimeout(timer); });

  // Set once, so clearing the URL doesn't collapse the field being edited.
  function openInitially(node: HTMLDetailsElement, open: boolean) { node.open = open; }

  function selectProvider(id: AiProvider) {
    draft = id === current.provider ? { ...current, mode: draft.mode }
      : { mode: draft.mode, provider: id, ...profileFor(id) };
    apiKey = '';
    message = '';
  }

  function validated(): AiSettings | undefined {
    if (draft.provider === 'copilot') return { ...draft, endpoint: '', model: '' };
    const model = draft.model.trim();
    const endpoint = draft.endpoint.trim();
    if (endpoint) {
      let url: URL;
      try { url = new URL(endpoint); }
      catch { message = 'Enter a complete server URL, including https:// or http://.'; return; }
      const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
      if (url.username || url.password || url.search || url.hash || !(url.protocol === 'https:' || loopback && url.protocol === 'http:')) {
        message = 'Use HTTPS (or HTTP for localhost) and leave credentials, query strings, and fragments out of the URL.';
        return;
      }
    }
    if (!model && (draft.mode !== 'off' || testing)) { message = 'Enter a model name.'; return; }
    return { ...draft, model, endpoint };
  }

  async function apply() {
    const settings = validated();
    if (!settings) return;
    busy = true;
    try {
      const hasKey = await onApply(settings, apiKey.trim(), remember ? 'remember' : 'session');
      apiKey = '';
      message = settings.mode !== 'off' && provider.keyRequired && !hasKey
        ? 'Saved for this vault. Add an API key to get suggestions.' : 'Saved for this vault.';
    } catch (reason) {
      message = String(reason);
      if (reason && remember && apiKey.trim() && /credential|secure storage/i.test(message)) message += ' Uncheck “Remember on this device” to use this key for the session.';
    }
    finally { busy = false; }
  }

  async function forgetKey() {
    busy = true;
    try { await onApply(current, '', 'forget'); apiKey = ''; message = 'Key forgotten.'; }
    catch (reason) { message = String(reason); }
    finally { busy = false; }
  }

  async function testConnection() {
    testing = true;
    message = '';
    try {
      const settings = validated();
      if (!settings) return;
      // This action never reads a note. Even disabled workspaces can test
      // connectivity with an explicitly submitted synthetic sentence.
      const text = await onTest(settings, apiKey.trim());
      message = text?.trim() ? 'Connected.' : 'Connected, but no suggestion came back.';
    } catch (reason) { message = String(reason); }
    finally { testing = false; }
  }

  async function connect(reset: 'none' | 'reconnect' | 'newCode' = 'none') {
    busy = true;
    message = '';
    try {
      if (reset !== 'none') {
        checking = false;
        clearTimeout(timer);
        const result = await copilot.reconnect();
        updateAccount(result);
        if (result.state === 'authorized') { message = 'Reconnected to GitHub Copilot.'; return; }
        if (reset === 'reconnect') { message = 'Sign in again to restore GitHub Copilot access.'; return; }
      }
      updateAccount(await copilot.start());
    } catch (reason) { message = String(reason); }
    finally { busy = false; }
  }

  async function check() {
    if (disposed || !checking) return;
    try {
      const value = await copilot.status();
      if (disposed) return;
      updateAccount(value);
      if (value.state === 'pending') timer = setTimeout(() => { void check(); }, 1200);
      else checking = false;
    } catch (reason) { message = String(reason); checking = false; }
  }

  async function continueSignIn() {
    if (account.verificationUri !== 'https://github.com/login/device') return;
    busy = true;
    message = '';
    try {
      await desktop.openWeb(account.verificationUri);
      updateAccount(await copilot.finish());
      if (!disposed && account.state === 'pending' && !checking) {
        checking = true;
        timer = setTimeout(() => { void check(); }, 1200);
      }
    } catch (reason) { message = String(reason); }
    finally { busy = false; }
  }

  async function signOut() {
    busy = true;
    message = '';
    checking = false;
    clearTimeout(timer);
    try { updateAccount(await copilot.signOut()); }
    catch (reason) { message = String(reason); }
    finally { busy = false; }
  }
</script>

{#snippet endpoint()}
  <div class="row"><div><label for="ai-endpoint"><strong>Server URL</strong></label></div>
    <input class="control" id="ai-endpoint" bind:value={draft.endpoint} placeholder={provider.endpoint} disabled={locked} maxlength="1024" spellcheck="false" /></div>
{/snippet}

{#snippet connection()}
  <div class="row"><div><label for="ai-provider"><strong>Provider</strong></label></div>
    <select class="control" id="ai-provider" value={draft.provider} disabled={locked} onchange={event => selectProvider(event.currentTarget.value as AiProvider)}>
      {#each Object.entries(aiProviders) as [id, info] (id)}<option value={id}>{info.label}</option>{/each}
    </select></div>
  {#if draft.provider === 'copilot'}
    <div class="row account">
      <div><strong>GitHub account</strong><small role="status">{#if account.state === 'authorized'}Connected{:else if pending && account.userCode}Enter code <code>{account.userCode}</code> on GitHub{:else if pending}Waiting for GitHub{:else if account.state === 'notAuthorized'}This account doesn’t have Copilot access{:else}Requires Copilot access and <code>@github/copilot-language-server</code> on this computer{/if}</small></div>
      <div class="actions">
        {#if account.state === 'authorized'}
          <button type="button" class="control" disabled={busy} onclick={() => connect('reconnect')}>Reconnect</button>
          <button type="button" class="control" disabled={busy} onclick={signOut}>Sign out</button>
        {:else if pending}
          {#if account.userCode}
            <button type="button" class="control" disabled={busy} onclick={async () => { try { await desktop.copyText(account.userCode!); message = 'Code copied.'; } catch { message = 'Could not copy. Type the code on GitHub instead.'; } }}>Copy code</button>
            <button type="button" class="control primary" disabled={busy} onclick={continueSignIn}>Open GitHub</button>
          {:else}
            <button type="button" class="control" disabled={busy} onclick={() => connect()}>Show code</button>
          {/if}
          <button type="button" class="control" disabled={busy} onclick={() => connect('newCode')}>New code</button>
        {:else}
          {#if account.state !== 'signedOut'}<button type="button" class="control" disabled={busy} onclick={signOut}>Sign out</button>{/if}
          <button type="button" class="control primary" disabled={busy} onclick={() => connect()}>Connect…</button>
        {/if}
      </div>
    </div>
  {:else}
    <div class="row"><div><label for="ai-key"><strong>{provider.keyRequired ? 'API key' : 'Access token'}</strong></label>{#if !provider.keyRequired}<small>Optional</small>{/if}</div>
      <div class="key"><input class="control" id="ai-key" type="password" bind:value={apiKey} disabled={locked} maxlength="1024" autocomplete="off" placeholder={savedKeyMatches ? savedOnDevice ? 'Saved on this device' : 'Set for this session' : ''} />
        {#if savedKeyMatches}<button type="button" class="control" disabled={locked} onclick={forgetKey}>Forget</button>{/if}</div></div>
    {#if apiKey.trim()}
      <label class="remember"><input type="checkbox" bind:checked={remember} disabled={locked} /> Remember on this device</label>
    {/if}
    <div class="row"><div><label for="ai-model"><strong>Model</strong></label></div>
      <input class="control" id="ai-model" bind:value={draft.model} placeholder={provider.model} disabled={locked} maxlength="150" spellcheck="false" /></div>
    {#if !provider.keyRequired}{@render endpoint()}{:else}
      {#key draft.provider}
        <details use:openInitially={!!draft.endpoint}><summary>Custom server</summary>{@render endpoint()}</details>
      {/key}
    {/if}
  {/if}
  {#if canTest}
    <div class="row"><div><strong>Connection</strong><small>Sends a sample sentence, not your notes</small></div>
      <button type="button" class="control" onclick={testConnection} disabled={locked}>{testing ? 'Testing…' : 'Test'}</button></div>
  {/if}
{/snippet}

<div class="ai">
  {#if issue}<p class="problem" role="status">{issue}</p>{/if}
  <div class="row"><div><label for="ai-mode"><strong>Suggestions</strong></label>
      {#if draft.mode !== 'off'}<small>{draft.mode === 'automatic' ? 'When you pause typing' : `When you press ${mod} Shift Enter`}, nearby note text is sent to <span class="destination">{destination}</span>.</small>{/if}</div>
    <select class="control" id="ai-mode" value={draft.mode} disabled={locked} onchange={event => selectMode(event.currentTarget.value as AiSettings['mode'])}>
      <option value="off">Off</option><option value="manual">On request</option><option value="automatic">As you type</option>
    </select></div>
  {#if draft.mode === 'off'}
    <details><summary>Provider settings</summary>{@render connection()}</details>
  {:else}
    {@render connection()}
  {/if}
  <div class="footer">
    {#if changed}
      <button type="button" class="control primary" onclick={apply} disabled={locked}>Save</button>
      <button type="button" class="control" onclick={discard} disabled={locked}>Discard</button>
    {/if}
    <span class="status" role="status">{message || (changed ? 'Not saved yet' : '')}</span>
  </div>
</div>

<style>
  .row > .control:is(input, select), .key { width: min(100%, 235px); }
  .row > div:first-child { flex: 1 1 100px; }
  .key { flex: none; display: flex; gap: 6px; }
  .key input { flex: 1; min-width: 0; }
  .account { flex-wrap: wrap; }
  .account > div:first-child { flex: 1 1 170px; }
  .actions { display: flex; flex-wrap: wrap; gap: 6px; }
  .destination { color: var(--ink); }
  .problem { margin: 0 0 6px; color: var(--danger); font-size: 12px; }
  .remember { display: flex; align-items: center; justify-content: flex-end; gap: 7px; padding-bottom: 10px; font-size: 12px; }
  details { border-top: 1px solid var(--line); padding: 8px 0; }
  .remember + .row, details + .row { border-top: 1px solid var(--line); }
  summary { width: fit-content; padding: 4px 0; color: var(--muted); font-size: 12px; cursor: pointer; }
  summary:focus-visible { outline: 2px solid var(--ring); outline-offset: 2px; }
  code { font: 11px var(--mono); color: var(--ink); }
  .footer { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; min-height: 30px; padding: 10px 0; }
  .status { color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
</style>
