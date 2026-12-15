// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-multiselect.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const root = '/Synthetic/Vault Multiselect';
  const note = (path, id = path) => ({ summary: { id, title: path.split('/').at(-1).replace('.md', ''), path, group: 'Workspace', modifiedMs: 1 }, text: `Fixture ${path}`, revision: '1' });
  let folders = ['Archive', 'Projects'];
  let notes = ['A.md', 'B.md', 'C.md', 'Home.md', 'Projects/Child.md'].map(path => note(path));
  const calls = [];
  let failSave = false, failPath;
  const catalog = () => ({ notes: notes.map(row => row.summary), folders });
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Selection fixture' };
    if (command === 'vault_catalog') return catalog();
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'save_note') {
      if (failSave) throw new Error('Synthetic stale revision');
      const row = notes.find(item => item.summary.id === args.id);
      row.text = args.text;
      return { summary: row.summary, revision: row.revision };
    }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'change_vault_tree') {
      const action = args.action;
      calls.push(action);
      if (failPath === action.path) throw new Error('Synthetic disk error');
      const matches = path => path === action.path || path.startsWith(`${action.path}/`);
      if (action.kind === 'relocate') {
        const map = path => matches(path) ? [action.parent, action.name].filter(Boolean).join('/') + path.slice(action.path.length) : path;
        folders = folders.map(map);
        for (const row of notes.filter(row => matches(row.summary.path))) {
          const path = map(row.summary.path);
          row.summary = { ...row.summary, path, id: path };
        }
      } else if (action.kind === 'remove') {
        folders = folders.filter(path => !matches(path));
        notes = notes.filter(row => !matches(row.summary.path));
        return { ...catalog(), recovery: null };
      } else throw new Error(`Unexpected operation ${action.kind}`);
      return catalog();
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  const saved = [key, `${key}.expanded`].map(key => [key, localStorage.getItem(key)]);
  localStorage.setItem(key, JSON.stringify({ active: 'Home.md', tabs: ['Home.md'], rail: true, railView: 'files', modal: true }));
  localStorage.removeItem(`${key}.expanded`);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const tree = () => document.querySelector('.rail-dock .vault-tree');
  const row = path => tree()?.querySelector(`[data-tree-path="${path}"]`);
  const selected = () => [...tree().querySelectorAll('[data-tree-path][aria-pressed=true]')].map(button => button.dataset.treePath).join('|');
  const click = (path, modifiers = {}) => row(path).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers }));
  const keydown = (path, key, modifiers = {}) => row(path).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers }));
  const button = (text, host = document) => [...host.querySelectorAll('button')].find(item => item.textContent.trim() === text);
  const menu = () => document.querySelector('.note-menu[open]');
  const dialog = () => document.querySelector('.vault-dialog[open]');
  const current = () => document.querySelector('.rail-dock [data-tab-id] .tab-main[aria-current=page]')?.closest('[data-tab-id]').dataset.tabId;
  const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
  const wait = async (test, reason) => {
    for (let i = 0; i < 120; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const expectSelection = paths => wait(() => selected() === paths.join('|'), `Expected selection ${paths.join(', ')}`);
  const mac = /Mac/.test(navigator.platform);
  const mod = mac ? { metaKey: true } : { ctrlKey: true };
  const option = { altKey: true };
  const shift = { shiftKey: true };
  const choice = async label => (await wait(() => menu() && button(label, menu()), `Missing menu item: ${label}`)).click();
  const destination = path => {
    const select = dialog().querySelector('select');
    select.value = path;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  };

  try {
    await wait(() => row('A.md') && current() === 'Home.md', 'Vault not ready');
    click('A.md', option);
    click('C.md', option);
    await expectSelection(['A.md', 'C.md']);
    assert(current() === 'Home.md', 'Option-click opened a note');
    click('C.md', option);
    await expectSelection(['A.md']);
    keydown('A.md', 'Escape');
    await expectSelection([]);
    click('C.md', shift);
    await expectSelection(['A.md', 'B.md', 'C.md']);
    keydown('C.md', 'ArrowUp', shift);
    await expectSelection(['A.md', 'B.md']);
    keydown('B.md', 'Escape');
    row('A.md').focus();
    keydown('A.md', 'v');
    keydown('A.md', 'j');
    keydown('B.md', 'j');
    keydown('C.md', 'k');
    await expectSelection(['A.md', 'B.md']);
    assert(document.activeElement === row('B.md') && tree().querySelector('.tree-selection').textContent.includes('Visual'), 'Vim selection did not follow focus');
    keydown('B.md', 'v');
    keydown('B.md', 'j');
    await expectSelection(['A.md', 'B.md']);
    keydown('C.md', 'Escape');
    await expectSelection([]);
    assert(document.activeElement === row('C.md'), 'First Escape should not return focus to the editor');
    keydown('C.md', 'a', mod);
    await expectSelection(['Archive', 'Projects', 'A.md', 'B.md', 'C.md', 'Home.md']);
    keydown('C.md', 'Escape');
    await expectSelection([]);
    click('A.md', mod);
    await wait(() => current() === 'A.md', 'Cmd/Ctrl-click no longer opens notes in a tab');
    assert(document.querySelector('[data-tab-id="Home.md"]'), 'Cmd/Ctrl-click replaced the previous tab');
    click('C.md', mod);
    await wait(() => current() === 'C.md', 'Could not open the note used for the pending-save check');
    keydown('C.md', ' ');
    click('A.md', option);
    await expectSelection(['A.md', 'C.md']);

    const editor = EditorView.findFromDOM(document.querySelector('#note-editor .cm-editor'));
    failSave = true;
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: ' updated' }, userEvent: 'input.type' });
    row('C.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const groupMenu = await wait(menu, 'Right-click did not open the multi-selection menu');
    assert([...groupMenu.querySelectorAll('button')].map(item => item.textContent.trim()).join('|') === 'Move 2 items to folder…|Move 2 items to Trash…',
      'Multi-selection menu should offer only the two concise move actions');
    await choice('Move 2 items to folder…');
    await wait(dialog, 'Missing group move dialog');
    destination('Archive');
    button('Move', dialog()).click();
    await wait(() => dialog().querySelector('[role=alert]')?.textContent.includes('Save pending edits'), 'A blocked save did not stop the group move');
    assert(!calls.length, 'One selected item was moved before the other saved');
    failSave = false;
    notes.push(note('Archive/A.md', 'collision'));
    button('Move', dialog()).click();
    await wait(() => dialog().querySelector('[role=alert]')?.textContent.includes('already exists'), 'A destination collision was not preflighted');
    assert(!calls.length, 'One selected item was moved despite the collision');
    notes = notes.filter(row => row.summary.id !== 'collision');
    failPath = 'C.md';
    button('Move', dialog()).click();
    await wait(() => dialog().querySelector('[role=alert]')?.textContent.includes('1 of 2'), 'A partial move was not reported');
    assert([...dialog().querySelectorAll('li')].map(li => li.textContent).join() === 'C.md', 'Retry should list only the remaining item');
    failPath = undefined;
    button('Move', dialog()).click();
    await wait(() => !dialog() && row('Archive/A.md') && row('Archive/C.md'), 'Retry did not finish the batch');
    assert(EditorView.findFromDOM(document.querySelector('#note-editor .cm-editor')) === editor && editor.state.sliceDoc().endsWith(' updated'), 'Batch move replaced or lost the active buffer');
    assert(calls.map(call => call.path).join('|') === 'A.md|C.md|C.md', 'Retry moved an already-moved item');

    click('Projects');
    await wait(() => row('Projects/Child.md'), 'Projects did not expand');
    click('Projects', option);
    click('Projects/Child.md', option);
    click('B.md', option);
    await expectSelection(['Projects', 'Projects/Child.md', 'B.md']);
    keydown('B.md', mac ? 'Backspace' : 'Delete');
    await wait(dialog, 'Keyboard Trash confirmation did not open');
    assert([...dialog().querySelectorAll('li')].map(li => li.textContent).join('|') === 'Projects|B.md', 'Selected child was not folded into its parent operation');
    assert(calls.length === 3, 'Trash ran before confirmation');
    button('Cancel', dialog()).click();
    await wait(() => !dialog(), 'Cancel did not dismiss Trash');
    keydown('Archive', 'ArrowLeft');
    await wait(() => !row('Archive/A.md'), 'Could not collapse the drop destination');
    await expectSelection(['Projects', 'Projects/Child.md', 'B.md']);
    const transfer = new DataTransfer();
    const drag = (path, type) => row(path).dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }));
    drag('B.md', 'dragstart');
    assert(drag('Projects', 'dragover'), 'A selected folder was accepted as its own destination');
    drag('Projects', 'drop');
    assert(calls.length === 3 && !dialog(), 'An invalid folder drop started a mutation');
    assert(!drag('Archive', 'dragover'), 'Destination did not accept the selected group');
    await wait(() => row('Archive/A.md'), 'Hovering over a collapsed drop target did not reveal its contents');
    drag('Archive', 'drop');
    await wait(() => row('Archive/Projects') && row('Archive/B.md') && !dialog(), 'Dragging selected items did not move the group');
    assert(calls.slice(3).map(call => call.path).join('|') === 'Projects|B.md', 'Dragging sent a folder’s child separately');
    keydown('Archive', 'Escape');
    click('Archive/Projects', option);
    click('Archive/B.md', option);
    keydown('Archive/B.md', 'F10', shift);
    await choice('Move 2 items to Trash…');
    await wait(dialog, 'Missing group Trash dialog');
    button('Move to Trash', dialog()).click();
    await wait(() => !dialog() && !row('Archive/Projects') && !row('Archive/B.md'), 'Group Trash did not finish');
    assert(calls.slice(5).every(call => call.kind === 'remove' && call.destination === 'system') && calls.length === 7, 'Trash did not use the system destination for both items');
    return { pointer: true, keyboard: true, visual: true, contextMenu: true, preflight: true, retry: true, drag: true, trash: true };
  } finally {
    await unmount(app);
    for (const [key, value] of saved) if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
  }
})
