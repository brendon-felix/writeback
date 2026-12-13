// With Vite running: swift scripts/webkit-smoke.swift scripts/palette-parity.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, undo, unmount } = await import('/scripts/editor-smoke.ts');
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const root = '/Synthetic/Vault Palette Parity';
  const key = `writeback.layout.1.vault:${root}`;
  const original = '# Home\n\nRead this. [[Target]]\n\n## Details\n\n| A | B |\n| --- | --- |\n| a | b |\n';
  const notes = new Map([
    ['vault-home', { path: 'Folder/Home.md', title: 'Home', text: original }],
    ['vault-target', { path: 'Folder/Target.md', title: 'Target', text: '# Target\n\nBack to [[Home]].' }],
  ]);
  const record = (id, note) => ({ summary: { id, path: note.path, title: note.title, group: 'Workspace', modifiedMs: 1 }, text: note.text, revision: '1' });
  const hostCalls = [];
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Parity' };
    if (command === 'vault_catalog') return { notes: [...notes].map(([id, note]) => record(id, note).summary), folders: ['Folder'] };
    if (command === 'read_note') return record(args.id, notes.get(args.id));
    if (command === 'save_note') {
      const note = notes.get(args.id);
      note.text = args.text;
      hostCalls.push(['save', args.id]);
      return record(args.id, note);
    }
    if (command === 'create_note') {
      const id = 'vault-copy', note = { title: 'Home copy', path: `${args.folder}/${args.name}`, text: args.text };
      notes.set(id, note);
      return record(id, note);
    }
    if (['open_file_in_default_app', 'reveal_file_in_manager', 'show_vault_trash'].includes(command)) hostCalls.push([command, args.id ?? args.root]);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'vault-home', tabs: ['vault-home'], rail: true, railView: 'tabs', live: false, modal: false }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = (selector, host = document) => host.querySelector(selector);
  const view = () => { const dom = find('#note-editor > .cm-editor'); return dom && EditorView.findFromDOM(dom); };
  const current = () => find('.rail-dock .tab-main[aria-current="page"]')?.closest('[data-tab-id]')?.dataset.tabId;
  const count = () => document.querySelectorAll('.rail-dock .tab-row').length;
  const wait = async (test, reason) => {
    for (let i = 0; i < 140; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const palette = () => find('.command-palette[open]');
  const close = dialog => dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
  const shortcut = () => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'k', code: 'KeyK', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true,
  }));
  const openPalette = async () => { shortcut(); return wait(palette, 'Could not open palette'); };
  const command = async (label, query = label) => {
    const dialog = await openPalette();
    const input = find('input', dialog);
    input.value = query;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    (await wait(() => [...dialog.querySelectorAll('[role=option]')].find(row => find('.label strong', row)?.textContent === label), `Missing command: ${label}`)).click();
    await wait(() => !palette(), 'Palette did not close');
  };
  const navigatorDialog = () => [...document.querySelectorAll('dialog[open]')].find(dialog => find('h2', dialog)?.textContent === 'Note navigator');
  try {
    await wait(view, 'Missing note editor');
    const first = view();
    first.focus();
    const start = original.indexOf('Read');
    first.dispatch({ selection: { anchor: start, head: start + 'Read'.length } });
    await command('Toggle Bold');
    await wait(() => first.state.sliceDoc().includes('**Read**'), 'Bold did not edit the selection');
    assert(undo(first) && first.state.sliceDoc() === original, 'Bold was not undoable');
    await command('Find and Replace in Current Note');
    await wait(() => document.activeElement === find('.cm-search input[name="replace"]'), 'Find and Replace did not focus the replacement field');
    find('.cm-search [name="close"]').click();
    await command('Enable Spellcheck');
    await wait(() => first.contentDOM.spellcheck, 'Spellcheck attribute was not updated');
    await command('Increase Editor Font Size');
    await wait(() => getComputedStyle(first.dom).fontSize === '16px', 'Editor font size did not change');
    await command('Show Note Outline');
    const outline = await wait(navigatorDialog, 'Outline did not open');
    [...outline.querySelectorAll('button')].find(button => button.textContent.includes('Details')).click();
    await wait(() => !navigatorDialog() && first.state.doc.lineAt(first.state.selection.main.head).text === '## Details', 'Outline did not jump to the heading');
    await command('Show Backlinks');
    const backlink = await wait(() => [...(navigatorDialog()?.querySelectorAll('button.row') ?? [])].find(button => button.textContent.includes('Target')), 'Backlink did not resolve');
    backlink.click();
    await wait(() => current() === 'vault-target' && view()?.state.doc.lineAt(view().state.selection.main.head).text.includes('[[Home]]'), 'Backlinks did not jump to the source reference');
    await command('Navigate Back');
    await wait(() => current() === 'vault-home' && view(), 'Back did not restore Home');
    await command('Switch to Live Preview');
    const cell = await wait(() => find('.wb-table-editor tbody td'), 'Missing editable table');
    const table = cell.closest('.wb-table-editor');
    cell.focus();
    await command('Table: Add row below', 'add row below');
    await wait(() => table.querySelectorAll('tbody tr').length === 2, 'Table command did not run in the focused grid');
    view().focus();
    const regular = await openPalette();
    assert(![...regular.querySelectorAll('[role=option]')].some(row => row.textContent.includes('Table: Add row below')), 'Table actions leaked out of the grid');
    close(regular);
    await wait(() => !palette(), 'Palette remained open');
    await command('Move Current File to Folder');
    close(await wait(() => find('.vault-dialog[open]'), 'Move action did not open the vault dialog'));
    await wait(() => !find('.vault-dialog[open]'), 'Move dialog did not close');
    await command('Open Current File in Default App');
    await wait(() => hostCalls.some(([command, id]) => command === 'open_file_in_default_app' && id === 'vault-home'), 'Native open did not receive the managed note ID');
    assert(hostCalls.some(([command, id]) => command === 'save' && id === 'vault-home'), 'Native open skipped saving the edited table');
    const source = view().state.sliceDoc();
    await command('Duplicate Current Note');
    await wait(() => current() === 'vault-copy' && count() === 2, 'Duplicate did not open in a separate tab');
    assert(notes.get('vault-copy').path === 'Folder/Home copy.md' && notes.get('vault-copy').text === source, 'Duplicate lost the source path or document text');
    await command('Close Tab');
    await wait(() => current() === 'vault-home' && count() === 1, 'Close did not return to Home');
    await command('Reopen Closed Tab');
    await wait(() => current() === 'vault-copy' && count() === 2, 'Reopen did not restore the closed note');
    await command('New Tab');
    await wait(() => !view() && count() === 3, 'New Tab did not show the launcher');
    const outside = await openPalette();
    const labels = [...outside.querySelectorAll('[role=option]')].map(row => row.textContent);
    assert(labels.some(label => label.includes('New Folder')) && !labels.some(label => label.includes('Toggle Bold') || label.includes('Show Backlinks') || label.includes('Move Current File to Folder')), 'Palette did not scope note-only actions');
    close(outside);
    return { editing: true, searchReplace: true, preferences: true, outline: true, backlinks: true, tableContext: true, files: true, tabs: true, launcher: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
