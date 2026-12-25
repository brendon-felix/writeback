// With Vite running, run against /scripts/webkit-fixture.html, or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const a = { kind: 'folder', root: '/Synthetic test/AI A', name: 'AI A' };
  const b = { kind: 'folder', root: '/Synthetic test/AI B', name: 'AI B' };
  const layout = workspace => `writeback.layout.1.vault:${workspace.root}`;
  const keys = [a, b].flatMap(space => [layout(space), `${layout(space)}.ai-completion`,
    ...['ollama', 'openai', 'copilot'].map(provider => `${layout(space)}.ai-profile.${provider}`)]);
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  for (const key of keys) localStorage.removeItem(key);
  const note = { id: 'vault-note-ai', title: 'Sample', path: 'Sample.md', group: 'Workspace', modifiedMs: 0 };
  const body = 'This example is about';
  const before = `---\nsecret: synthetic-frontmatter\n---\n\n${body}`;
  const prediction = ' **the next step** and [[Project|its notes]].\n- Review';
  for (const space of [a, b]) localStorage.setItem(layout(space), JSON.stringify({
    active: note.id, tabs: [note.id], live: true, modal: false, rail: true,
    positions: { [note.id]: { anchor: before.length, head: before.length } },
  }));
  let workspace = a;
  let stored = before;
  let copilot = 'stopped';
  let fail = false;
  let revision = 1;
  const calls = [];
  const secrets = new Map();
  const bindingId = binding => [binding.workspace, binding.provider, binding.endpoint].join('::');
  mockIPC((command, data) => {
    calls.push({ command, data });
    if (command === 'get_workspace') return workspace;
    if (command === 'choose_workspace') return workspace = b;
    if (command === 'vault_catalog') return { notes: [note], folders: [] };
    if (command === 'read_note') return { summary: note, text: stored, revision: String(revision) };
    if (command === 'save_note') { stored = data.text; return { summary: note, text: stored, revision: String(++revision) }; }
    if (command === 'list_vault_attachments') return [];
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'ai_key_status') return secrets.has(bindingId(data.binding));
    if (command === 'ai_key_save') secrets.set(bindingId(data.binding), data.apiKey);
    if (command === 'ai_key_remove') secrets.delete(bindingId(data.binding));
    if (command === 'ai_http_complete') {
      if (fail) return Promise.reject('The AI provider denied access. Check the API key and permissions.');
      return prediction;
    }
    if (command === 'copilot_status' || command === 'copilot_resume') return { state: copilot };
    if (command === 'copilot_sign_in_start') {
      copilot = 'pending';
      return { state: copilot, verificationUri: 'https://github.com/login/device', userCode: 'TEST-CODE' };
    }
    if (command === 'copilot_sign_in_finish') return { state: copilot = 'authorized' };
    if (command === 'copilot_reconnect') return { state: 'authorized' };
    if (command === 'copilot_sign_out') return { state: copilot = 'signedOut' };
    if (command === 'copilot_complete') return prediction;
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const app = mount(Workspace, { target: document.getElementById('app') });
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const wait = async (test, reason) => {
    // Changing a setting can replace controls; never return one about to be removed.
    await new Promise(resolve => requestAnimationFrame(resolve));
    for (let i = 0; i < 180; i++) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const content = () => document.querySelector('#note-editor .cm-content');
  const dialog = () => document.querySelector('.workspace-settings[open]');
  const action = label => [...dialog().querySelectorAll('button')].find(button => button.textContent.trim() === label);
  const value = (id, value) => {
    const control = dialog().querySelector(`#ai-${id}`);
    control.value = value;
    control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  };
  const ghost = () => content()?.querySelector('.wb-ai-ghost');
  const invoked = name => calls.filter(({ command }) => command === name).map(({ data }) => data);
  const press = (key, extra = {}) => content().dispatchEvent(new KeyboardEvent('keydown', {
    key, keyCode: { Tab: 9, Escape: 27, Enter: 13 }[key] ?? 0, bubbles: true, cancelable: true, ...extra,
  }));
  const openAi = async () => {
    document.querySelector('.rail-settings:not(.rail-vault)').click();
    await wait(dialog, 'Settings did not open');
    dialog().querySelector('#settings-tab-ai').click();
    await wait(() => dialog().querySelector('#ai-mode'), 'Missing AI settings section');
  };
  const apply = async () => { (await wait(() => action('Save'), 'Save did not appear after a change')).click(); await wait(() => dialog().textContent.includes('Saved for this vault.'), 'AI settings did not save'); };
  try {
    await wait(content, 'Editor did not mount');
    await openAi();
    assert(dialog().querySelector('#ai-mode').value === 'off', 'AI was not off by default');
    value('mode', 'manual');
    value('endpoint', 'https://ollama.example.invalid');
    value('model', 'test-llama');
    (await wait(() => action('Test') && !action('Test').disabled && action('Test'), 'Missing Test action')).click();
    await wait(() => dialog().textContent.includes('Connected.'), 'Sample test failed');
    const first = invoked('ai_http_complete')[0];
    assert(first.sample && first.request.prefix === '' && first.request.suffix === '' && invoked('ai_allow_test').length === 1,
      'Connection test did not use the protected, native sample route');
    await apply();
    assert(invoked('ai_configure').at(-1)?.enabled === true, 'Note egress was not explicitly enabled');
    dialog().querySelector('[aria-label="Close settings"]').click();
    await wait(() => !dialog(), 'Settings did not close');
    content().focus();
    await wait(() => !content().closest('[data-wb-caret-parked]') && document.activeElement === content(), 'Editor did not restore the caret');
    press('Enter', { [accel]: true, shiftKey: true });
    await wait(ghost, 'No inline completion');
    const inline = invoked('ai_http_complete').at(-1).request;
    assert(inline.prefix.trim() === body && !inline.prefix.includes('synthetic-frontmatter'), 'Sent unexpected note context');
    assert(ghost().querySelector('strong')?.textContent === 'the next step' && ghost().textContent.includes('its notes'), 'Live Preview did not style the suggestion');
    assert(Number(getComputedStyle(ghost()).opacity) < 1 && !ghost().querySelector('a,img'), 'Ghost was not dimmed or inert');
    assert(stored === before, 'Suggestion changed the note before acceptance');
    press('Tab');
    await wait(() => stored === before + prediction, 'Tab did not save the exact Markdown insertion');
    assert(!ghost(), 'Accepted ghost was not removed');

    await openAi();
    value('provider', 'openai');
    value('key', 'synthetic-key-one');
    await apply();
    assert(invoked('ai_key_save').at(-1).binding.workspace === `folder:${a.root}`, 'Key was not scoped to the current workspace');
    assert(keys.every(key => !localStorage.getItem(key)?.includes('synthetic-key')), 'Key leaked into app settings storage');
    fail = true;
    (await wait(() => action('Test') && !action('Test').disabled && action('Test'), 'Missing Test action')).click();
    await wait(() => dialog().textContent.includes('denied access'), 'Auth error was not shown in settings');
    value('key', 'synthetic-key-two');
    await apply();
    fail = false;
    (await wait(() => action('Test') && !action('Test').disabled && action('Test'), 'Missing Test action')).click();
    await wait(() => dialog().textContent.includes('Connected.'), 'Replacement key could not be tested');
    (await wait(() => action('Forget') && !action('Forget').disabled && action('Forget'), 'Missing Forget action')).click();
    await wait(() => dialog().textContent.includes('Key forgotten.') && !secrets.size, 'Could not forget the key');

    value('provider', 'copilot');
    await wait(() => action('Connect…'), 'No connect action');
    (await wait(() => action('Connect…') && !action('Connect…').disabled && action('Connect…'), 'Missing Connect… action')).click();
    await wait(() => dialog().textContent.includes('TEST-CODE'), 'Device code not shown');
    (await wait(() => action('Open GitHub') && !action('Open GitHub').disabled && action('Open GitHub'), 'Missing Open GitHub action')).click();
    await wait(() => action('Reconnect'), 'Copilot authorization did not update');
    assert(invoked('open_web_link').at(-1)?.url === 'https://github.com/login/device', 'Wrong device-code URL');
    (await wait(() => action('Reconnect') && !action('Reconnect').disabled && action('Reconnect'), 'Missing Reconnect action')).click();
    await wait(() => dialog().textContent.includes('Reconnected to GitHub Copilot.') && !action('Sign out')?.disabled, 'Could not reconnect');
    (await wait(() => action('Sign out') && !action('Sign out').disabled && action('Sign out'), 'Missing Sign out action')).click();
    await wait(() => action('Connect…') && copilot === 'signedOut', 'Could not sign out').catch(reason => {
      throw new Error(`${reason.message}: ${copilot}; ${calls.slice(-6).map(call => call.command).join(', ')}; ${dialog()?.querySelector('.status')?.textContent}`);
    });
    value('provider', 'ollama');
    await wait(() => dialog().querySelector('#ai-endpoint')?.value === 'https://ollama.example.invalid', 'Ollama profile forgotten after switching providers');
    dialog().querySelector('#settings-tab-general').click();
    await wait(() => action('Open Folder as Vault…'), 'Missing workspace switching action');
    action('Open Folder as Vault…').click();
    await wait(() => workspace === b && content() && !document.querySelector('.workspace').inert, 'Could not switch vaults');
    await openAi();
    assert(dialog().querySelector('#ai-mode').value === 'off', 'AI opt-in leaked across vaults');
    return { inertGhost: true, exactAutosave: true, privateContext: true, credentialRepair: true, deviceFlow: true, vaultIsolation: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
