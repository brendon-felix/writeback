// With Vite running: swift scripts/webkit-smoke.swift scripts/quick-archive.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const vault = { kind: 'folder', root: '/Synthetic/Quick Archive', name: 'Quick Archive' };
  const folder = 'Archive/Processed';
  const id = path => `vault-${path}`;
  const files = new Map([
    ['Inbox/B.md', { text: 'Start here', time: 10 }],
    ['Inbox/Z.md', { text: 'Wrap here', time: 30 }],
    ['Inbox/Package.zst', { time: 20 }],
    ['Inbox/Nested/Skip.md', { text: 'Not a sibling', time: 40 }],
    ['Inbox/Nested/Remain.md', { text: 'Stay in Gallery', time: 50 }],
  ]);
  const note = (path, file) => ({ summary: { id: id(path), title: path.split('/').at(-1).replace(/\.md$/, ''), group: 'Workspace', path, modifiedMs: file.time }, text: file.text, revision: String(file.time) });
  const catalog = () => ({
    folders: ['Inbox', 'Inbox/Nested', ...([...files.keys()].some(path => path.startsWith(`${folder}/`)) ? ['Archive', folder] : [])],
    notes: [...files].filter(([, file]) => file.text !== undefined).map(([path, file]) => note(path, file).summary),
    files: [...files].filter(([, file]) => file.text === undefined).map(([path]) => path),
    attachmentTimes: Object.fromEntries([...files].map(([path, file]) => [path, { modifiedMs: file.time }])),
  });
  const opened = [];
  const attempts = [], completed = [], reads = [];
  let refuseFirst = true;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return catalog();
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') {
      reads.push(args.id);
      const path = args.id.slice('vault-'.length), file = files.get(path);
      if (file?.text === undefined) throw new Error('Not a text file');
      return note(path, file);
    }
    if (command === 'open_file_in_default_app') { opened.push(args.id); return; }
    if (command === 'read_vault_attachment') throw new Error('Generic files must not be read as attachments');
    if (command === 'save_note') {
      const path = args.id.slice('vault-'.length), file = files.get(path);
      file.text = args.text;
      return note(path, file);
    }
    if (command === 'change_vault_tree') {
      const { kind, root, path, parent } = args.action;
      if (kind !== 'archive' || root !== vault.root || parent !== folder) throw new Error('Incorrect archive command');
      attempts.push(path);
      if (refuseFirst) { refuseFirst = false; throw new Error('Destination already exists'); }
      const found = files.get(path);
      if (!found) throw new Error('Missing source file');
      files.set(`${parent}/${path.split('/').at(-1)}`, found);
      files.delete(path);
      completed.push(path);
      return catalog();
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const prefs = `${key}.file-locations`;
  const backup = [key, prefs].map(key => [key, localStorage.getItem(key)]);
  localStorage.setItem(key, JSON.stringify({ active: id('Inbox/B.md'), tabs: [id('Inbox/B.md')], live: false, rail: true, railView: 'tabs', fileTreeSort: 'modified-desc' }));
  localStorage.removeItem(prefs);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const $ = sel => document.querySelector(sel);
  const view = () => $('#note-editor > .cm-editor') && EditorView.findFromDOM($('#note-editor > .cm-editor'));
  const title = () => $('.breadcrumbs .note-title')?.textContent?.trim();
  const tab = () => $('.tab-main[aria-current="page"]')?.closest('[data-tab-key]')?.dataset.tabKey;
  const wait = async (test, reason) => {
    for (let i = 0; i < 160; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(reason);
  };
  const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
  async function archive() {
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'k', code: 'KeyK', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true,
    }));
    const palette = await wait(() => $('.command-palette[open]'), 'Command palette did not open');
    const input = palette.querySelector('input');
    input.value = 'Quick Archive';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    (await wait(() => [...palette.querySelectorAll('[role=option]')].find(row => row.querySelector('.label strong')?.textContent === 'Quick Archive'), 'Quick Archive was not offered')).click();
    await wait(() => !$('.command-palette[open]'), 'Palette did not close');
  }
  try {
    await wait(() => view()?.state.sliceDoc() === 'Start here', 'The initial file did not open');
    const origin = await wait(tab, 'Missing the initiating tab');
    await archive();
    const location = await wait(() => $('.workspace-settings[open] #settings-archive-folder'), 'The unconfigured command did not open its setting');
    assert(attempts.length === 0, 'Unconfigured archiving wrote to the vault');
    location.value = `${folder}/`;
    location.dispatchEvent(new Event('input', { bubbles: true }));
    $('.workspace-settings[open] [aria-label="Close settings"]').click();
    await wait(() => !$('.workspace-settings[open]'), 'Settings did not close');
    view().dispatch({ changes: { from: 0, insert: 'Edited: ' }, userEvent: 'input.type' });
    await archive();
    await wait(() => document.body.textContent.includes('Destination already exists'), 'A blocked archive did not report its error');
    assert(title() === 'B.md' && completed.length === 0 && files.get('Inbox/B.md').text === 'Edited: Start here', 'The blocked archive advanced or lost unsaved text');
    await archive();
    await wait(() => title() === 'Z.md' && view()?.state.sliceDoc() === 'Wrap here', 'The last file did not wrap to the first in file-tree sort order');
    assert(tab() === origin && files.get(`${folder}/B.md`).text === 'Edited: Start here', 'Archive did not keep the same tab or saved bytes');
    await archive();
    await wait(() => $('#vault-gallery:not([inert])') && $('[aria-label="Gallery path"] [aria-current="page"]')?.textContent === 'Inbox', 'Archiving the last file did not return to the original folder');
    assert(!opened.length, 'Quick Archive launched another app');
    const packageCard = await wait(() => $('[data-gallery-note="attachment:Inbox/Package.zst"]'), 'Missing unsupported file card');
    const tabCount = document.querySelectorAll('[data-tab-key]').length;
    packageCard.click();
    packageCard.click();
    await wait(() => opened.length, 'An unsupported file did not open in its default app');
    for (let i = 0; i < 8; i++) await new Promise(resolve => requestAnimationFrame(resolve));
    assert(opened.join() === 'attachment:Inbox/Package.zst', 'A double-click opened the file twice');
    assert($('#vault-gallery:not([inert])') && !$('.attachment-fallback') && document.querySelectorAll('[data-tab-key]').length === tabCount &&
      !reads.some(key => key.includes('Package.zst')), 'Opening an unsupported file changed the current view');
    packageCard.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const packageMenu = await wait(() => $('.note-menu[open]'), 'Missing unsupported file menu');
    const labels = [...packageMenu.querySelectorAll('button')].map(button => button.textContent.trim());
    assert(labels.includes('Open in default app') && !labels.includes('Open in new tab'), 'Unsupported file menu offered a tab');
    [...packageMenu.querySelectorAll('button')].find(button => button.textContent.trim() === 'Quick Archive').click();
    await wait(() => completed.length === 3 && !packageCard.isConnected, 'The unsupported file was not archived');
    assert(completed.join('|') === 'Inbox/B.md|Inbox/Z.md|Inbox/Package.zst', 'Incorrect source files were archived');
    assert(files.has('Inbox/Nested/Skip.md') && files.has(`${folder}/Package.zst`), 'The binary or nested file landed in the wrong folder');
    (await wait(() => $('[data-gallery-folder="Inbox/Nested"]'), 'Missing nested folder card')).click();
    const card = await wait(() => $('[data-gallery-note="vault-Inbox/Nested/Skip.md"]'), 'Missing nested note card');
    card.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const menu = await wait(() => $('.note-menu[open]'), 'Missing Gallery context menu');
    [...menu.querySelectorAll('button')].find(button => button.textContent.trim() === 'Quick Archive').click();
    await wait(() => document.body.textContent.includes(`Archived to ${folder}/Skip.md`), 'Gallery archive did not finish');
    assert($('#vault-gallery:not([inert])') && $('[aria-label="Gallery path"] [aria-current="page"]')?.textContent === 'Nested' &&
      $('[data-gallery-note="vault-Inbox/Nested/Remain.md"]') && !card.isConnected, 'Archiving a Gallery card opened its sibling or left the folder');
    return { configuration: true, collision: true, saves: true, followsTreeSort: true, staysInTab: true, wraps: true, genericFile: true, opensExternally: true, sourceFolder: true, staysInGallery: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
