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
  const pending = $derived(account.state === 'pending');

  function updateAccount(value: typeof account) {
    if (disposed) return;
    account = value.state === 'pending' && account.state === 'pending' ? { ...account, ...value } : value;
    onCopilotStatus(value.state === 'authorized');
  }

  $effect(() => {
    if (draft.provider === 'copilot') void copilot.status().then(updateAccount).catch(() => {});
  });

  onDestroy(() => { disposed = true; clearTimeout(timer); });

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
        ? 'Saved for this workspace. Enter an API key to use this provider.' : 'Saved for this workspace.';
    } catch (reason) {
      message = String(reason);
      if (reason && remember && apiKey.trim() && /credential|secure storage/i.test(message)) message += ' Uncheck “Remember on this device” to use this key for the session.';
    }
    finally { busy = false; }
  }

  async function forgetKey() {
    busy = true;
    try { await onApply(current, '', 'forget'); apiKey = ''; message = 'Credential removed.'; }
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
      message = text?.trim() ? 'Connected. The provider returned a completion.' : 'Connected, but the provider returned no completion.';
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

<p>Off by default in each workspace. The selected provider receives nearby text from the current note, not your vault or file path. Automatic mode sends that text as you pause while typing. Only enable it for notes you’re willing to share with that provider. Apply your settings and confirm the destination when Writeback asks.</p>
{#if issue}<p role="status">{issue}</p>{/if}
<div class="fields">
  <label for="ai-mode">Suggestions</label>
  <select id="ai-mode" bind:value={draft.mode} disabled={busy || testing}>
    <option value="off">Off</option><option value="manual">On request</option><option value="automatic">As you type</option>
  </select>
  <label for="ai-provider">Provider</label>
  <select id="ai-provider" value={draft.provider} disabled={busy || testing} onchange={event => selectProvider(event.currentTarget.value as AiProvider)}>
    {#each Object.entries(aiProviders) as [id, info] (id)}<option value={id}>{info.label}</option>{/each}
  </select>
  {#if draft.provider !== 'copilot'}
    <label for="ai-model">Model</label>
    <input id="ai-model" bind:value={draft.model} placeholder={provider.model} disabled={busy || testing} maxlength="150" spellcheck="false" />
    <label for="ai-endpoint">Server URL</label>
    <input id="ai-endpoint" bind:value={draft.endpoint} placeholder={provider.endpoint} disabled={busy || testing} maxlength="1024" spellcheck="false" />
    <label for="ai-key">{provider.keyRequired ? 'API key' : 'Bearer token (optional)'}</label>
    <input id="ai-key" type="password" bind:value={apiKey} disabled={busy || testing} maxlength="1024" autocomplete="off" placeholder={savedKeyMatches ? 'Enter a replacement key' : ''} />
  {/if}
</div>
{#if draft.provider === 'copilot'}
  <p>Install GitHub’s <code>@github/copilot-language-server</code> on this computer and make its executable available to Writeback. Copilot access is required. Writeback reuses your GitHub session when you return to an enabled workspace.</p>
  <div class="actions">
    {#if account.state === 'authorized'}
      <span>Connected to GitHub Copilot.</span><button disabled={busy} onclick={() => connect('reconnect')}>Reconnect</button><button disabled={busy} onclick={signOut}>Sign out</button>
    {:else if pending && account.userCode}
      <span>Device code: <code>{account.userCode}</code></span>
      <button disabled={busy} onclick={async () => { try { await desktop.copyText(account.userCode!); message = 'Device code copied.'; } catch { message = 'Copy the displayed code to enter on GitHub.'; } }}>Copy code</button>
      <button disabled={busy} onclick={continueSignIn}>Open GitHub to authorize</button>
      <button disabled={busy} onclick={() => connect('newCode')}>Get a new code</button>
    {:else if pending}
      <span>Waiting for GitHub authorization…</span><button disabled={busy} onclick={() => connect()}>Show device code</button>
      <button disabled={busy} onclick={() => connect('newCode')}>Get a new code</button>
    {:else}
      <button disabled={busy} onclick={() => connect()}>Connect GitHub Copilot</button>
      {#if account.state === 'notAuthorized' || account.state === 'stopped'}<button disabled={busy} onclick={signOut}>{account.state === 'stopped' ? 'Sign out of stored session' : 'Sign out to switch accounts'}</button>{/if}
    {/if}
  </div>
{:else}
  <label class="remember"><input type="checkbox" bind:checked={remember} disabled={busy || testing} /> Remember on this device</label>
  <p>{savedKeyMatches ? (savedOnDevice ? 'A key is saved in this device’s credential store.' : 'A key is set for this session.') : 'Keys can be saved in the OS credential store or used just for this session.'}
    Leave the URL blank for the default. For a remote Ollama server, enter its HTTPS base URL.</p>
{/if}
<p>Request: <kbd>{mod} Shift Enter</kbd> · Accept: <kbd>Tab</kbd> · Dismiss: <kbd>Esc</kbd>. In Vim, suggestions are available in Insert mode.</p>
<div class="actions">
  <button onclick={apply} disabled={busy || testing}>Apply AI settings</button>
  {#if draft.provider !== 'copilot' || account.state === 'authorized'}
    <button onclick={testConnection} disabled={busy || testing || (provider.keyRequired && !apiKey.trim() && !savedKeyMatches)}>{testing ? 'Testing…' : 'Test with sample text'}</button>
    {#if draft.provider !== 'copilot' && savedKeyMatches}<button disabled={busy || testing} onclick={forgetKey}>Forget key</button>{/if}
  {/if}
</div>
<p class="status" role="status">{message}</p>

<style>
  p, .actions span { color: var(--muted); font-size: 12px; margin: 0 0 10px; }
  .fields { display: grid; grid-template-columns: auto minmax(0, 1fr); align-items: center; gap: 7px 12px; margin-bottom: 12px; }
  label { font-size: 12px; font-weight: 620; }
  .remember { display: flex; align-items: center; gap: 7px; margin-bottom: 5px; }
  .remember input { min-height: 0; }
  input, select, button { min-width: 0; min-height: 30px; border-radius: 8px; border: 1px solid var(--line); padding: 4px 10px; background: var(--rail-control); color: var(--ink); font: inherit; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; margin-bottom: 9px; }
  .actions span { margin: 0; }
  button:hover:not(:disabled) { background: var(--teal-wash); }
  button:focus-visible, input:focus-visible, select:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  kbd, code { font: 11px var(--mono); color: var(--ink); }
  .status { min-height: 15px; overflow-wrap: anywhere; }
</style>
