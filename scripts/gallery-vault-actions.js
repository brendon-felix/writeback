// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-vault-actions.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery actions', name: 'Arrowhead' };
  const makeNote = (path, text = '') => ({
    summary: { id: `vault:${path}`, title: path.split('/').at(-1).replace(/\.md$/, ''), path, group: 'Workspace', modifiedMs: 1 }, text, revision: '1',
  });
  let folders = ['Notebook'];
  let notes = [makeNote('Notebook/Field.md', 'Field notes')];
  const recovery = [];
  let mutation;
  const catalog = () => ({ folders: [...folders], notes: notes.map(note => note.summary) });
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return catalog();
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return notes.find(note => note.summary.id === args.id);
    if (command === 'create_note') {
      const created = makeNote([args.folder, args.name].filter(Boolean).join('/'));
      notes.push(created);
      return created;
    }
    if (command === 'change_vault_tree') {
      const action = mutation = args.action;
      const destination = [action.parent, action.name].filter(Boolean).join('/');
      const matches = path => path === action.path || action.folder && path.startsWith(`${action.path}/`);
      const relocate = path => destination + path.slice(action.path.length);
      if (action.kind === 'new-folder') folders.push(destination);
      if (action.kind === 'relocate') {
        folders = folders.map(path => matches(path) ? relocate(path) : path);
        notes = notes.map(note => matches(note.summary.path) ? makeNote(relocate(note.summary.path), note.text) : note);
      }
      if (action.kind === 'remove') {
        recovery.push(action.path);
        folders = folders.filter(path => !matches(path));
        notes = notes.filter(note => !matches(note.summary.path));
        return { ...catalog(), recovery: action.destination === 'vault' ? `.trash/${action.path}` : null };
      }
      return catalog();
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const previous = localStorage.getItem(key);
  const locationKey = `${key}.file-locations`;
  const oldLocations = localStorage.getItem(locationKey);
  localStorage.removeItem(locationKey);
  localStorage.setItem(key, JSON.stringify({ tabViews: [{ key: 'tab-1', view: { galleryPath: '' } }], activeTab: 'tab-1', rail: true }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const frame = () => document.querySelector('#vault-gallery:not([inert])');
  const folder = path => frame()?.querySelector(`[data-gallery-folder="${path}"]`);
  const note = path => frame()?.querySelector(`[data-gallery-note="vault:${path}"]`);
  const crumb = () => document.querySelector('[aria-label="Gallery path"] [aria-current="page"]');
  const dialog = () => document.querySelector('.vault-dialog[open]');
  const item = (menu, label) => [...menu.querySelectorAll('button')].find(button => button.textContent.trim() === label);
  const keyEvent = (target, key, options = {}) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  async function menu(target, keyboard = false) {
    if (keyboard) { target.focus(); keyEvent(target, 'F10', { shiftKey: true }); }
    else target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    return wait(() => document.querySelector('.note-menu[open]'), 'Gallery context menu did not open');
  }
  async function action(target, label, keyboard) {
    const popup = await menu(target, keyboard);
    const button = item(popup, label);
    assert(button, `Gallery menu did not offer ${label}`);
    button.click();
    return wait(dialog, `No dialog for ${label}`);
  }
  function submit(form, name) {
    if (name !== undefined) {
      const input = form.querySelector('input[type=text]');
      input.value = name;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    form.querySelector('[type=submit]').click();
  }
  try {
    const notebook = await wait(() => folder('Notebook'), 'Gallery root did not load');
    const popup = await menu(notebook, true);
    assert(item(popup, 'Open in Gallery') && item(popup, 'Rename…') && item(popup, 'Move to Trash…'), 'Folder menu did not share file tree actions');
    popup.dispatchEvent(new Event('cancel', { cancelable: true }));
    await wait(() => document.activeElement === notebook && !document.querySelector('.note-menu[open]'), 'Dismissing the menu lost card focus');

    const newFolder = await action(notebook, 'New folder…');
    assert(newFolder.textContent.includes('In Notebook'), 'Folder-card creation did not target the clicked folder');
    submit(newFolder, 'Drafts');
    await wait(() => !dialog() && notebook.querySelector('.folder-meta')?.textContent === '1 note · 1 subfolder', 'Creating a subfolder did not refresh the folder card');
    notebook.click();
    const draftFolder = await wait(() => folder('Notebook/Drafts'), 'Created folder was not in Notebook');
    const renameFolder = await action(draftFolder, 'Rename…');
    assert(renameFolder.querySelector('input').value === 'Drafts', 'Folder rename did not preload its name');
    submit(renameFolder, 'Archive');
    await wait(() => !dialog() && folder('Notebook/Archive') && !folder('Notebook/Drafts'), 'Renamed folder did not replace its card');

    const renameNote = await action(note('Notebook/Field.md'), 'Rename…', true);
    assert(renameNote.querySelector('input[type=text]').value === 'Field' && renameNote.querySelector('[type=checkbox]').checked,
      'Note rename did not use the shared filename and link-update controls');
    submit(renameNote, 'Survey');
    await wait(() => !dialog() && note('Notebook/Survey.md') && !note('Notebook/Field.md'), 'Renamed note did not replace its card');
    assert(mutation.updateLinks && mutation.folder === false, 'Gallery rename did not request note link updates');
    const open = await menu(note('Notebook/Survey.md'));
    item(open, 'Open note').click();
    const content = await wait(() => document.querySelector('#note-editor [data-wb-caret-parked] .cm-content'), 'Open note did not browse with the caret parked');
    keyEvent(content, 'Escape');
    await wait(() => note('Notebook/Survey.md'), 'Escape did not return to the Gallery after opening via the menu');

    folder('Notebook/Archive').click();
    await wait(() => frame()?.textContent.includes('This folder is empty'), 'Empty Gallery folder did not open');
    const newNote = await action(frame().querySelector('.empty'), 'New note here…');
    assert(newNote.textContent.includes('In Notebook/Archive'), 'Background creation did not target the visible folder');
    submit(newNote, 'New entry');
    await wait(() => !frame() && document.activeElement?.classList.contains('cm-content'), 'Created note did not open ready to edit');
    document.querySelector('.history-pill [aria-label="Back"]').click();
    await wait(() => note('Notebook/Archive/New entry.md'), 'Back did not show the created note in its Gallery folder');

    const trashNote = await action(note('Notebook/Archive/New entry.md'), 'Move to Trash…');
    assert(trashNote.textContent.includes('system trash') && recovery.length === 0, 'Removing a note should confirm the default system trash first');
    submit(trashNote);
    await wait(() => !dialog() && !note('Notebook/Archive/New entry.md'), 'Trashed note card remained in the Gallery');
    assert(mutation.destination === 'system', 'Default deletion did not request system trash');
    keyEvent(crumb(), 'Escape');
    await wait(() => folder('Notebook/Archive'), 'Could not leave Archive');
    const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
    keyEvent(document.activeElement, ',', { [accel]: true });
    (await wait(() => document.querySelector('.workspace-settings[open] #settings-tab-files'), 'Could not open Files and links')).click();
    const select = await wait(() => document.querySelector('#settings-trash-destination'), 'Missing Deleted files setting');
    select.value = 'vault';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('.workspace-settings[open] [aria-label="Close settings"]').click();
    await wait(() => !document.querySelector('.workspace-settings[open]'), 'Settings did not close');
    const trashFolder = await action(folder('Notebook/Archive'), 'Move to Trash…');
    assert(trashFolder.textContent.includes('This folder and everything in it') && trashFolder.textContent.includes('.trash'), 'Folder confirmation did not name the folder contents and configured vault trash');
    submit(trashFolder);
    await wait(() => !dialog() && !folder('Notebook/Archive'), 'Trashed folder card remained in the Gallery');
    assert(recovery.join(',') === 'Notebook/Archive/New entry.md,Notebook/Archive' && mutation.folder && mutation.destination === 'vault', 'Gallery did not use the chosen recoverable note and folder destinations');
    assert(crumb()?.textContent === 'Notebook', 'Managing Gallery items navigated away from their parent');
    return { cardMenu: true, keyboardFocus: true, create: true, rename: true, trash: true };
  } finally {
    await unmount(app);
    if (previous === null) localStorage.removeItem(key); else localStorage.setItem(key, previous);
    if (oldLocations === null) localStorage.removeItem(locationKey); else localStorage.setItem(locationKey, oldLocations);
  }
})
