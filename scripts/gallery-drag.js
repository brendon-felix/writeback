// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-drag.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery Drag', name: 'Arrowhead' };
  let folders = ['Notebook', 'Archive', 'Bundle', 'Bundle/Inside'];
  let paths = ['Card.md', 'Tab.md', 'Other.md', 'Archive/Tree.md'];
  const note = path => ({ id: path, path, title: path.split('/').at(-1).slice(0, -3), group: 'Workspace', modifiedMs: 1 });
  const catalog = () => ({ folders, notes: paths.map(note) });
  let moves = 0;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return catalog();
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return { summary: note(args.id), text: 'Example note', revision: '1' };
    if (command === 'change_vault_tree') {
      const { path, parent, name, kind } = args.action;
      if (kind !== 'relocate') throw new Error('Expected a move');
      const dest = [parent, name].filter(Boolean).join('/');
      const remap = value => value === path || value.startsWith(`${path}/`) ? dest + value.slice(path.length) : value;
      folders = folders.map(remap);
      paths = paths.map(remap);
      moves++;
      return catalog();
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const old = localStorage.getItem(key);
  const oldExpanded = localStorage.getItem(`${key}.expanded`);
  localStorage.setItem(key, JSON.stringify({ activeTab: 'gallery', tabViews: [
    { key: 'gallery', view: { galleryPath: '' } }, { key: 'tab', view: { id: 'Tab.md' } }, { key: 'other', view: { id: 'Other.md' } },
  ], rail: true }));
  localStorage.setItem(`${key}.expanded`, JSON.stringify(['Archive']));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const frame = () => document.querySelector('#vault-gallery:not([inert])');
  const folder = path => frame()?.querySelector(`[data-gallery-folder="${path}"]`);
  const card = path => frame()?.querySelector(`[data-gallery-note="${path}"]`);
  const tree = path => document.querySelector(`.rail-dock [data-tree-path="${path}"]`);
  const tab = id => document.querySelector(`.rail-dock [data-tab-id="${id}"] .tab-main`);
  const crumb = path => document.querySelector(`.breadcrumbs [data-vault-drop-folder="${path}"]`);
  const vaultDialog = () => document.querySelector('.vault-dialog[open]');
  const drag = (source, target, valid = true, clientY = 0) => {
    const dt = new DataTransfer();
    const fire = (node, type) => node.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true, clientY }));
    assert(source?.draggable && target, 'Missing draggable source or destination');
    assert(fire(source, 'dragstart'), 'Drag was blocked');
    assert(fire(target, 'dragover') !== valid, `Unexpected drop eligibility (${target.outerHTML.slice(0, 100)})`);
    assert(fire(target, 'drop') !== valid, 'Unexpected drop result');
    fire(source, 'dragend');
    assert(!document.querySelector('[data-vault-drop-active]'), 'Drop indicator did not clear');
  };
  async function move(source, target, installed, expected) {
    const before = moves;
    drag(source, target);
    await wait(() => moves === before + 1 && !vaultDialog() && installed(), `Move did not finish: ${expected}`);
  }
  try {
    await wait(() => card('Card.md'), 'Gallery did not load');
    await move(card('Card.md'), folder('Notebook'), () => !card('Card.md') && folder('Notebook').textContent.includes('Card'), 'Gallery note into folder');
    await move(folder('Bundle'), folder('Notebook'), () => !folder('Bundle') && folder('Notebook').querySelector('.folder-meta')?.textContent === '1 note · 1 subfolder', 'Gallery folder into folder');
    folder('Notebook').click();
    await wait(() => folder('Notebook/Bundle'), 'Notebook did not open');
    assert(folders.includes('Notebook/Bundle/Inside'), 'Moving a Gallery folder lost its subtree');
    drag(folder('Notebook/Bundle'), folder('Notebook/Bundle'), false);
    drag(card('Notebook/Card.md'), frame(), false);
    await move(folder('Notebook/Bundle'), crumb(''), () => !folder('Notebook/Bundle') && folders.includes('Bundle/Inside'), 'Folder up via ancestor breadcrumb');
    document.querySelector('.rail-dock [aria-label="Show files"]').click();
    await wait(() => tree('Archive')?.getClientRects().length, 'File tree did not show');
    drag(tree('Notebook'), frame(), false);
    if (!tree('Archive/Tree.md')) tree('Archive').click();
    await wait(() => tree('Archive/Tree.md'), 'Tree note did not appear');
    await move(card('Notebook/Card.md'), tree('Archive'), () => tree('Archive/Card.md'), 'Gallery to file tree');
    await move(tree('Archive/Tree.md'), frame(), () => card('Notebook/Tree.md'), 'File tree to current Gallery');
    await move(tree('Archive/Card.md'), crumb(''), () => tree('Card.md'), 'File tree to breadcrumb');
    document.querySelector('.rail-dock [aria-label="Show tabs"]').click();
    await wait(() => tab('Tab.md')?.getClientRects().length, 'Tabs did not show');
    const other = tab('Other.md');
    drag(other, tab('Tab.md'), true, tab('Tab.md').getBoundingClientRect().top + 1);
    await wait(() => other.getBoundingClientRect().top < tab('Tab.md').getBoundingClientRect().top, 'Tab reordering stopped working');
    await move(tab('Tab.md'), frame(), () => card('Notebook/Tab.md') && tab('Notebook/Tab.md'), 'Tab to current folder and tab ID remap');
    await move(tab('Other.md'), crumb('Notebook'), () => card('Notebook/Other.md') && tab('Notebook/Other.md'), 'Tab to current breadcrumb');
    crumb('').click();
    await wait(() => folder('Archive'), 'Root did not reopen');
    await move(tab('Notebook/Tab.md'), folder('Archive'), () => tab('Archive/Tab.md') && folder('Archive').textContent.includes('Tab'), 'Tab onto folder card');
    document.querySelector('.rail-dock [aria-label="Show files"]').click();
    await wait(() => tree('Card.md')?.getClientRects().length, 'Root note missing from tree');
    await move(tree('Card.md'), folder('Archive'), () => paths.includes('Archive/Card.md') && !card('Card.md'), 'Tree onto folder card');
    assert(moves === 10, 'An invalid drop initiated a move');

    const marked = () => [...frame().querySelectorAll('button[aria-pressed=true]')];
    const click = (node, modifiers) => node.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...modifiers }));
    const press = (node, key, modifiers) => node.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...modifiers }));
    const mod = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    click(folder('Archive'), mod);
    click(folder('Notebook'), { shiftKey: true });
    await wait(() => marked().length === 3 && marked().includes(folder('Bundle')), 'Shift-click did not select the card range');
    click(folder('Bundle'), { altKey: true });
    await wait(() => marked().length === 2, 'Alt-click did not toggle a selected card');
    drag(folder('Archive'), folder('Notebook'), false);
    press(folder('Notebook'), 'Escape');
    await wait(() => !marked().length, 'Escape did not clear the selection');
    press(folder('Notebook'), 'a', mod);
    await wait(() => marked().length === 3, 'Select all did not select the current folder’s cards');
    frame().click();
    await wait(() => !marked().length, 'Clicking blank Gallery space did not clear selection');
    folder('Notebook').click();
    await wait(() => card('Notebook/Other.md') && card('Notebook/Tree.md'), 'Could not open Notebook to select notes');
    press(card('Notebook/Other.md'), ' ');
    await wait(() => marked().length === 1, 'Space did not select the focused card');
    press(card('Notebook/Other.md'), 'Escape');
    await wait(() => !marked().length && crumb('Notebook'), 'Escape navigated away before clearing the selection');
    press(card('Notebook/Other.md'), ' ');
    click(card('Notebook/Tree.md'), mod);
    card('Notebook/Other.md').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const menu = await wait(() => document.querySelector('.note-menu[open]'), 'Group menu did not open');
    assert(menu.textContent.includes('Move 2 items to folder'), 'Menu did not target the selected group');
    menu.dispatchEvent(new Event('cancel', { cancelable: true }));
    await wait(() => !document.querySelector('.note-menu[open]'), 'Group menu did not close');
    drag(card('Notebook/Tree.md'), crumb(''));
    await wait(() => moves === 12 && !vaultDialog() && paths.includes('Tree.md') && paths.includes('Other.md'), 'Batch drag did not move both notes via the breadcrumb');
    assert(!marked().length && crumb('Notebook'), 'Batch move left stale selection or changed folders');
    press(crumb('Notebook'), 'Escape');
    await wait(() => card('Tree.md') && tab('Other.md'), 'Moved cards or open tab did not follow the batch');
    click(folder('Bundle'), mod);
    click(card('Tree.md'), mod);
    await wait(() => marked().length === 2, 'Could not select a folder and a note together');
    drag(folder('Bundle'), tree('Archive'));
    await wait(() => moves === 14 && !vaultDialog() && paths.includes('Archive/Tree.md') && folders.includes('Archive/Bundle/Inside'),
      'Mixed Gallery selection did not move to the file tree folder');
    return { galleryMoves: true, breadcrumbs: true, treeMoves: true, tabMovesAndReorder: true, invalidDropsBlocked: true, multiselectAndBatchDrag: true };
  } finally {
    await unmount(app);
    if (old === null) localStorage.removeItem(key); else localStorage.setItem(key, old);
    if (oldExpanded === null) localStorage.removeItem(`${key}.expanded`); else localStorage.setItem(`${key}.expanded`, oldExpanded);
  }
})
