// With Vite running, navigate to /scripts/webkit-fixture.html, then verify the sidebar with mock Tauri IPC.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const saved = localStorage.getItem('writeback.layout.1');
  try {
    localStorage.removeItem('writeback.layout.1');
    mockWindows('main');
    const notes = ['welcome', 'course', 'project'].map(id => ({ id, title: id, group: 'Workspace', modifiedMs: 0 }));
    mockIPC((command, args) => {
      if (command === 'get_workspace') return { kind: 'preview' };
      if (command === 'list_notes') return notes;
      if (command === 'read_note') return { summary: notes.find(note => note.id === args.id), text: 'Test note', revision: '1' };
      if (command === 'pending_local_files') return { notes: [], errors: [] };
    }, { shouldMockEvents: true });
    await import('/src/main.ts');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const wait = async (test, message) => {
      for (let i = 0; i < 50; i++) { if (test()) return; await frame(); }
      throw new Error(message);
    };
    const dock = document.querySelector('.rail-dock');
    const rows = () => [...dock.querySelectorAll('.tab-slot')];
    const order = () => rows().map(row => row.dataset.tabId).join(',');
    const assert = (condition, message) => { if (!condition) throw new Error(message); };
    const noMotion = async action => {
      await frame();
      assert(rows().every(row => !row.getAnimations({ subtree: true }).length), `${action} animated a tab`);
    };
    await wait(() => dock.querySelector('.tab-row.active'), 'Workspace did not mount');
    await noMotion('Restoring the tabs');
    const from = rows()[0].querySelector('.tab-main');
    const target = rows()[2];
    const transfer = new DataTransfer();
    const drag = (element, type, y = 0) => element.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, clientY: y, bubbles: true, cancelable: true }));
    drag(from, 'dragstart');
    drag(target, 'dragover', target.getBoundingClientRect().bottom - 2);
    await frame();
    assert(target.querySelector('.drop-after'), 'Drop indicator did not follow drag');
    drag(target, 'drop', target.getBoundingClientRect().bottom - 2);
    await wait(() => order() === 'course,project,welcome', 'Tab order did not change');
    await noMotion('Dropping the tab');
    assert(from.closest('.tab-row').classList.contains('active'), 'Dragging changed the active tab');
    assert(JSON.parse(localStorage.getItem('writeback.layout.1')).tabs.join(',') === order(), 'Tab order was not saved');
    from.focus();
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await wait(() => order() === 'course,welcome,project', 'Keyboard reorder failed');
    await noMotion('Reordering by keyboard');
    dock.querySelector('button[aria-label="New tab"]').click();
    await wait(() => rows().length === 4, 'New tab did not appear');
    const blank = rows().at(-1);
    await noMotion('Opening a tab');
    blank.querySelector('.tab-close').click();
    await frame();
    assert(!blank.isConnected && rows().length === 3, 'Closing a tab did not remove it immediately');
    await noMotion('Closing a tab');
    document.querySelector('.sidebar-toggle').click();
    await wait(() => dock.inert, 'Docked sidebar did not close');
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', clientX: 1, clientY: 100 }));
    const floating = document.querySelector('.rail.drawer');
    await wait(() => floating.classList.contains('visible'), 'Hover drawer did not open');
    assert(!floating.inert && !floating.querySelector('.rail-tabs-view').hidden && floating.querySelector('.rail-files-view').hidden, 'Hover drawer did not inherit the Tabs view');
    floating.querySelector('[aria-label="Show files"]').click();
    await wait(() => floating.querySelector('.rail-tabs-view').hidden && !floating.querySelector('.rail-files-view').hidden, 'Hover drawer showed both panels or failed to switch');
    document.querySelector('.sidebar-toggle').click();
    await wait(() => !dock.inert && !dock.querySelector('.rail-files-view').hidden && dock.querySelector('.rail-tabs-view').hidden, 'Dock did not inherit the Files view from the drawer');
    const workspace = dock.closest('.workspace');
    const editor = document.querySelector('.cm-editor');
    const focusShortcut = () => window.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'f', code: 'KeyF', altKey: true, [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true,
      bubbles: true, cancelable: true,
    }));
    focusShortcut();
    await wait(() => workspace.classList.contains('focus-mode') && dock.inert, 'Focus Mode did not collapse the sidebar');
    assert(getComputedStyle(document.querySelector('.display-toggle')).display === 'none', 'Focus Mode left the display toggle visible');
    assert(document.querySelector('.cm-editor') === editor, 'Focus Mode remounted the editor');
    focusShortcut();
    await wait(() => !workspace.classList.contains('focus-mode') && !dock.inert, 'Leaving Focus Mode did not restore the sidebar');
    return { drag: true, keyboard: true, persisted: true, addAndRemove: true, noMotion: true, drawerViews: true, focusMode: true };
  } finally {
    if (saved === null) localStorage.removeItem('writeback.layout.1');
    else localStorage.setItem('writeback.layout.1', saved);
  }
})
