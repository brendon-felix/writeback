// With Vite running: swift scripts/webkit-smoke.swift scripts/board-templates.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { readBoard, writeBoard } = await import('/src/board.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic test/Templates', name: 'Templates test' };
  const revision = 'a'.repeat(64);
  const shape = (id, x) => ({ id, type: 'shape', kind: 'rectangle', color: 'blue', size: 4, filled: true, x, y: 5000, width: 108, height: 54 });
  const line = { id: 'l', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 5108, y: 5027 }, { x: 5216, y: 5027 }], tail: false, head: true, from: { id: 'a', side: 'right', at: .5 }, to: { id: 'b', side: 'left', at: .5 } };
  const files = new Map([
    ['Main.board.svg', writeBoard([{ id: 'a', type: 'text', color: 'ink', size: 20, x: 0, y: 0, text: 'Already here' }])],
    ['Kit/Flow.board.svg', writeBoard([shape('a', 5000), shape('b', 5216), line])],
  ]);
  const saves = [];
  const header = args => { const n = new DataView(args.buffer).getUint32(0, true); return { ...JSON.parse(new TextDecoder().decode(args.slice(4, 4 + n))), bytes: args.slice(4 + n) }; };
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { notes: [], folders: ['Kit'], attachments: [...files.keys()] };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_vault_attachment') return files.get(args.path).slice().buffer;
    if (command === 'read_editable_file') return new Uint8Array([...new TextEncoder().encode(revision), ...files.get(args.path)]).buffer;
    if (command === 'save_editable_file') { const { path, bytes } = header(args); files.set(path, bytes); saves.push(path); return revision; }
    if (command === 'import_attachment') {
      const { name, folder, bytes } = header(args), path = folder ? `${folder}/${name}` : name;
      if (files.has(path)) throw new Error('A file was imported over another');
      files.set(path, bytes);
      return path;
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`, locationKey = `${key}.file-locations`;
  localStorage.removeItem(key);
  localStorage.removeItem('writeback.board');
  localStorage.setItem(locationKey, JSON.stringify({ templateFolder: 'Kit' }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 160; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const press = (key, extra = {}, target = find('.board-input .cm-content')) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
  const alt = (shiftKey = false) => press('t', { code: 'KeyT', altKey: true, shiftKey });
  const primary = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const picker = () => find('.picker[open][aria-label="Insert template"]');
  const naming = () => find('.picker[open][aria-labelledby="template-name-title"]');
  const items = path => readBoard(files.get(path));
  const outlines = () => document.querySelectorAll('.board .outline:not(.group)').length;
  const board = () => find('.board');
  const menu = async () => {
    const rect = board().getBoundingClientRect(), at = { clientX: rect.left + 200, clientY: rect.top + 60 };
    const under = document.elementFromPoint(at.clientX, at.clientY);
    under.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, ...at }));
    return at;
  };
  const menuItem = label => [...document.querySelectorAll('.note-menu [role=menuitem]')].find(item => item.textContent.trim() === label);
  try {
    (await wait(() => [...document.querySelectorAll('.rail button')].find(button => button.textContent.trim() === 'Main'), 'The board is not listed')).click();
    await wait(board, 'The board did not open');
    await wait(() => find('[data-board-text]'), 'The board is empty');

    // The board runs under the titlebar, which is clear until something on the board passes beneath it.
    const bar = find('.window-bar'), edge = find('.top-edge'), text = () => find('[data-board-text]').getBoundingClientRect();
    const covered = edge.getBoundingClientRect().bottom, clear = () => getComputedStyle(edge).backgroundColor === 'rgba(0, 0, 0, 0)';
    const pan = (target, deltaY) => target.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY }));
    assert(board().getBoundingClientRect().top === find('.note-pane').getBoundingClientRect().top, 'The board does not reach under the titlebar');
    assert(text().top >= covered && !find('.board.underlaps'), 'The board opened with its text under the titlebar');
    const hovered = bar.matches(':hover');
    if (!hovered) assert(clear(), 'The titlebar is not clear at rest');
    const start = text().top, distance = start - 20;
    pan(bar, distance);
    await wait(() => find('.board.underlaps') && Math.abs(text().top - 20) < 1, 'Scrolling over the titlebar did not pan the board under it');
    assert(!clear(), 'The titlebar is not glass over the board');
    pan(board(), -distance);
    await wait(() => !find('.board.underlaps'), 'The titlebar did not clear');
    if (!hovered) assert(clear(), 'The titlebar kept its glass');

    // The shortcut opens a picker with only templates and pictures of them.
    alt();
    await wait(picker, 'The shortcut did not open the picker');
    const rows = [...picker().querySelectorAll('.picker-items button')];
    assert(rows.length === 1 && rows[0].textContent.includes('Flow'), `The picker lists ${rows.map(row => row.textContent)}`);
    await wait(() => picker().querySelector('.template-thumb img.ready'), 'The template has no picture');
    if (globalThis.holdPicker) return 'held';
    press('Enter', {}, picker().querySelector('input'));
    await wait(() => outlines() === 3, 'The template was not inserted and selected');
    assert(!picker() && find('.board .outline.group') && document.querySelectorAll('.board .handle').length === 8, 'The inserted items are not one group');
    assert(board().contains(document.activeElement), 'The board lost focus');
    const pane = board().getBoundingClientRect(), group = find('.board .outline.group').getBoundingClientRect();
    assert(group.left >= pane.left && group.right <= pane.right && group.top >= pane.top && group.bottom <= pane.bottom, 'The inserted items are out of view');
    await wait(() => saves.includes('Main.board.svg'), 'The board was not saved');
    const made = items('Main.board.svg'), added = made.slice(1);
    assert(made.length === 4 && added.every(item => !['a', 'b', 'l'].includes(item.id)), 'The copies kept their IDs');
    const arrow = added.find(item => item.type === 'line');
    assert(added.some(item => item.id === arrow.from.id) && added.some(item => item.id === arrow.to.id), 'The arrow came loose');
    assert(items('Kit/Flow.board.svg')[0].id === 'a', 'The template changed');

    // The group moves as one, and one undo each takes back the move and the template.
    const count = () => document.querySelectorAll('.board .board-items > svg > g').length;
    press('ArrowRight');
    await wait(() => find('.board .outline.group').getBoundingClientRect().left > group.left + .5, 'The group did not move');
    press('z', { [primary]: true }); press('z', { [primary]: true });
    await wait(() => count() === 0, 'Undo did not remove the whole template');

    // Right-click inserts where it was pressed.
    press('Escape');
    const at = await menu();
    (await wait(() => menuItem('Insert template…'), 'The menu does not offer templates')).click();
    (await wait(() => picker()?.querySelector('.picker-items button'), 'The menu did not open the picker')).click();
    await wait(() => outlines() === 3, 'The menu did not insert the template');
    const placed = find('.board .outline.group').getBoundingClientRect();
    assert(Math.abs((placed.left + placed.right) / 2 - at.clientX) < 40, `The template landed at ${(placed.left + placed.right) / 2}, not ${at.clientX}`);

    // A selection saves as a template of its own, and a taken name is refused.
    alt(true);
    await wait(naming, 'The save shortcut did not open the dialog');
    const field = naming().querySelector('input'), submit = () => naming().querySelector('[type=submit]').click();
    assert(field.value === 'Main' && naming().textContent.includes('3 selected items'), 'The dialog does not describe the selection');
    const name = value => { field.value = value; field.dispatchEvent(new Event('input', { bubbles: true })); };
    name('Flow'); submit();
    await wait(() => naming().querySelector('[role=alert]')?.textContent.includes('already exists'), 'A taken name was accepted');
    if (globalThis.holdName) return 'held';
    name('Part'); submit();
    await wait(() => !naming() && files.has('Kit/Part.board.svg'), 'The template was not saved');
    assert(items('Kit/Part.board.svg').length === 3, 'The selection was not saved alone');

    // The whole board, from the picker, after which both new templates are listed.
    press('Escape');
    find('[aria-label="Insert template"]').click();
    (await wait(() => picker()?.querySelector('.picker-footer button'), 'The picker cannot save a template')).click();
    await wait(naming, 'The picker did not open the dialog');
    submit();
    await wait(() => files.has('Kit/Main.board.svg'), 'The whole board was not saved');
    assert(items('Kit/Main.board.svg').length === 4, 'The whole board is incomplete');
    await wait(() => !naming(), 'The dialog stayed open');
    await new Promise(resolve => setTimeout(resolve, 100));
    alt();
    await wait(() => picker()?.querySelectorAll('.picker-items button').length === 3, 'New templates are not listed');
    press('Escape', {}, picker().querySelector('input'));
    await wait(() => !picker(), 'Escape did not close the picker');

    // Starting a new board from a template.
    press('k', { code: 'KeyK', [primary]: true });
    const search = await wait(() => find('dialog[open] input'), 'No command palette');
    search.value = 'New Whiteboard from Template';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 100));
    press('Enter', {}, search);
    const choices = await wait(() => picker()?.querySelectorAll('.picker-items button').length === 3 && [...picker().querySelectorAll('.picker-items button')], 'No picker on a new board');
    choices.find(row => row.textContent.includes('Flow')).click();
    await wait(() => outlines() === 3, 'The new board is empty');
    await wait(() => files.has('Untitled whiteboard.board.svg'), 'The new board was not saved');
    assert(items('Untitled whiteboard.board.svg').length === 3, 'The new board is incomplete');
    return { picks: true, inserts: true, selects: true, undoes: true, placesAtPointer: true, savesSelection: true, savesBoard: true, startsBoards: true };
  } finally { if (!globalThis.holdPicker && !globalThis.holdName) { await unmount(app); localStorage.removeItem(key); localStorage.removeItem(locationKey); } }
})
