// With Vite running, run against /scripts/webkit-fixture.html or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const a = { kind: 'folder', root: '/Synthetic test/Settings A', name: 'Settings A' };
  const b = { kind: 'folder', root: '/Synthetic test/Settings B', name: 'Settings B' };
  const note = { id: 'vault-note', title: 'Note', path: 'Note.md', group: 'Workspace', modifiedMs: 0 };
  const key = vault => `writeback.layout.1.vault:${vault.root}`;
  const layout = vault => JSON.parse(localStorage.getItem(key(vault)));
  const initial = { active: note.id, tabs: [note.id], live: true, modal: false, lineNumbers: false, spellcheck: false, rail: true };
  const blendingKey = 'writeback.image-background-blending';
  const themeKey = 'writeback.theme';
  const themes = [];
  const keys = [themeKey, key(a), key(b), `${key(a)}.properties-mode`, `${key(b)}.properties-mode`, `${key(a)}.file-locations`, `${key(b)}.file-locations`, blendingKey];
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  for (const storageKey of keys) localStorage.removeItem(storageKey);
  for (const vault of [a, b]) localStorage.setItem(key(vault), JSON.stringify(initial));
  let workspace = a;
  const creations = [];
  mockIPC((command, args) => {
    if (command === 'plugin:app|set_app_theme') { themes.push(args.theme); return; }
    if (command === 'get_workspace') return workspace;
    if (command === 'choose_workspace') return workspace = workspace === a ? b : a;
    if (command === 'vault_catalog') return { notes: [note], folders: ['Inbox'] };
    if (command === 'create_note') {
      creations.push(args);
      return { summary: { ...note, id: 'vault-new', title: 'Untitled', path: `${args.defaultFolder}/Untitled.md` }, text: '', revision: '1' };
    }
    if (command === 'read_note') return { summary: note, text: '# Settings fixture', revision: '1' };
    if (command === 'list_vault_attachments') return [];
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  let app = mount(Workspace, { target: document.getElementById('app') });
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const wait = async (test, reason) => {
    for (let i = 0; i < 160; i++) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const keypress = (key, extra = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, ...extra, bubbles: true, cancelable: true }));
  const dialog = () => document.querySelector('.workspace-settings[open]');
  const tab = id => dialog()?.querySelector(`#settings-tab-${id}`);
  const selected = id => tab(id)?.getAttribute('aria-selected') === 'true';
  const control = label => dialog().querySelector(`[role="switch"][aria-label="${label}"]`);
  const blending = () => control('Image background blending');
  const rootBlending = () => document.documentElement.getAttribute('data-image-background-blending');
  const action = label => [...dialog().querySelectorAll('button')].find(button => button.textContent.trim() === label);
  const fontSize = () => document.querySelector('.note-pane').style.getPropertyValue('--wb-editor-font-size');
  const editor = () => document.querySelector('#note-editor > .cm-editor');
  const setting = id => dialog().querySelector(`#settings-${id}`);
  function input(id, value, event) {
    const field = setting(id);
    field.value = value;
    field.dispatchEvent(new Event(event, { bubbles: true }));
  }
  const open = async () => {
    keypress(',', { [accel]: true });
    return wait(dialog, 'Settings did not open with the shortcut');
  };
  const show = async id => { tab(id).click(); await wait(() => selected(id), `Missing ${id} section`); };
  try {
    await wait(editor, 'Editor did not mount');
    const launcher = document.querySelector('.rail-dock .rail-settings:not(.rail-vault)');
    launcher.click();
    await wait(dialog, 'Settings did not open from the sidebar');
    await wait(() => document.activeElement === tab('general'), 'General did not receive focus');
    assert(dialog().textContent.includes(a.root), 'General did not identify the active vault');
    keypress('ArrowDown');
    await wait(() => selected('files') && document.activeElement === tab('files'), 'Keyboard did not switch and focus the Files and links tab');
    assert(setting('location-notes').options.length === 3 && setting('location-attachments').options.length === 4, 'Location choices differ from Obsidian');
    assert(!setting('folder-notes') && !setting('folder-attachments') && !setting('attachment-subfolder'), 'Folder fields appeared in Vault folder mode');
    input('location-notes', 'specified', 'change');
    await wait(() => setting('folder-notes'), 'Missing note path for specified mode');
    assert(setting('vault-folders').querySelector('option').value === 'Inbox', 'No vault folder suggestions');
    input('folder-notes', 'Inbox/Today', 'input');
    input('location-attachments', 'specified', 'change');
    await wait(() => setting('folder-attachments'), 'Missing attachment path for specified mode');
    input('folder-attachments', 'Central', 'input');
    input('location-attachments', 'subfolder', 'change');
    await wait(() => setting('attachment-subfolder') && !setting('folder-attachments'), 'Subfolder mode did not reveal its separate field');
    input('attachment-subfolder', 'Media', 'input');
    assert(setting('trash-destination').value === 'system', 'System trash was not the default');
    input('trash-destination', 'vault', 'change');
    keypress('ArrowDown');
    await wait(() => selected('editor') && document.activeElement === tab('editor'), 'Keyboard did not switch and focus the Editor tab');
    for (const label of ['Live Preview', 'Vim mode', 'Line numbers', 'Spellcheck']) control(label).click();
    await wait(() => editor().classList.contains('wb-source') && editor().querySelector('.cm-lineNumbers'), 'Editor controls did not apply immediately');
    assert(layout(a).modal && layout(a).spellcheck, 'Editor preferences were not saved');
    const properties = dialog().querySelector('select');
    properties.value = 'hidden';
    properties.dispatchEvent(new Event('change', { bubbles: true }));
    await show('appearance');
    assert(blending().getAttribute('aria-checked') === 'true' && rootBlending() === null, 'Image background blending was not on by default');
    blending().click();
    await wait(() => blending().getAttribute('aria-checked') === 'false' && rootBlending() === 'off', 'Disabling blending did not update the document root');
    assert(setting('theme').value === 'system', 'Theme did not follow the system by default');
    for (const value of ['dark', 'light', 'system']) input('theme', value, 'change');
    assert(JSON.stringify(themes) === '["dark","light",null]' && localStorage.getItem(themeKey) === 'system', 'Theme choices were not applied and saved');
    const size = dialog().querySelector('input[type=number]');
    size.value = '99';
    size.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(() => fontSize() === '28px' && size.value === '28', 'Editor font size did not clamp and apply');
    action('Reset text size').click();
    await wait(() => fontSize() === '15px' && size.value === '15', 'Reset text size did not apply');
    control('Readable line width').click();
    assert(layout(a).readableWidth === false, 'Readable width preference did not save');
    dialog().querySelector('[aria-label="Close settings"]').click();
    await wait(() => !dialog() && document.activeElement === launcher, 'Closing did not return focus to the sidebar');
    keypress('k', { [accel]: true });
    const themeCommand = await wait(() => [...document.querySelectorAll('.command-palette [role="option"]')].find(item => /Switch to (Light|Dark) Mode/.test(item.textContent)), 'Palette has no light/dark command');
    const target = themeCommand.textContent.includes('Dark') ? 'dark' : 'light';
    themeCommand.click();
    await wait(() => themes.at(-1) === target && localStorage.getItem(themeKey) === target, 'Palette did not switch the theme');
    await wait(() => !document.querySelector('.command-palette'), 'Palette did not close');
    launcher.focus();
    keypress('?');
    await wait(() => selected('shortcuts') && document.activeElement === tab('shortcuts'), '? did not land directly in Shortcuts');
    dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
    await wait(() => !dialog() && document.activeElement === launcher, 'Escape did not restore focus');
    await open();
    action('Open Folder as Vault…').click();
    await wait(() => workspace === b && !document.querySelector('.workspace').inert && !!editor(), 'Settings did not switch vaults');
    await open();
    await show('editor');
    assert(control('Line numbers').getAttribute('aria-checked') === 'false' && dialog().querySelector('select').value === 'visible', 'Preferences leaked across vaults');
    await show('files');
    assert(setting('location-notes').value === 'root' && setting('location-attachments').value === 'root' && setting('trash-destination').value === 'system', 'File locations leaked across vaults');
    await show('appearance');
    assert(blending().getAttribute('aria-checked') === 'false' && rootBlending() === 'off', 'Switching vaults changed the app-wide blending preference');
    await unmount(app);
    assert(rootBlending() === null, 'Unmount did not release the document root attribute');
    workspace = a;
    app = mount(Workspace, { target: document.getElementById('app') });
    await wait(editor, 'Remounted editor did not load');
    assert(rootBlending() === 'off', 'Remount did not restore disabled blending before opening Settings');
    await open();
    await show('appearance');
    assert(blending().getAttribute('aria-checked') === 'false', 'Switch did not show the persisted blending preference');
    blending().click();
    await wait(() => blending().getAttribute('aria-checked') === 'true' && rootBlending() === null, 'Re-enabling blending did not remove the root attribute');
    assert(localStorage.getItem(blendingKey) === 'true', 'Re-enabling blending did not save the preference');
    await show('editor');
    assert(control('Line numbers').getAttribute('aria-checked') === 'true' && dialog().querySelector('select').value === 'hidden', 'Settings did not survive remount');
    await show('files');
    assert(setting('folder-notes').value === 'Inbox/Today' && setting('attachment-subfolder').value === 'Media' && setting('trash-destination').value === 'vault', 'Location settings did not survive remount');
    input('location-attachments', 'specified', 'change');
    await wait(() => setting('folder-attachments')?.value === 'Central', 'Switching modes forgot the attachment folder');
    dialog().querySelector('[aria-label="Close settings"]').click();
    await wait(() => !dialog(), 'Settings did not close');
    keypress('n', { [accel]: true });
    await wait(() => creations[0]?.defaultFolder === 'Inbox/Today', 'New Note did not use the saved location');
    return { sidebar: true, keyboardSections: true, dismissalFocus: true, liveUpdates: true, vaultIsolation: true, persisted: true, fileLocations: true, imageBackgroundBlending: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
