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
    await wait(() => dock.querySelector('.tab-row.active'), 'Workspace did not mount');
    await frame();
    await Promise.all(rows().flatMap(row => row.getAnimations().map(anim => anim.finished)));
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
    assert(from.closest('.tab-row').classList.contains('active'), 'Dragging changed the active tab');
    assert(JSON.parse(localStorage.getItem('writeback.layout.1')).tabs.join(',') === order(), 'Tab order was not saved');
    from.focus();
    from.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    await wait(() => order() === 'course,welcome,project', 'Keyboard reorder failed');
    dock.querySelector('button[aria-label="New tab"]').click();
    await wait(() => rows().length === 4, 'New tab did not appear');
    const blank = rows().at(-1);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await frame();
      assert(blank.getAnimations().length, 'Opening a tab did not animate');
      await Promise.all(blank.getAnimations().map(anim => anim.finished));
    }
    blank.querySelector('.tab-close').click();
    await frame();
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      assert(blank.isConnected && blank.getAnimations().length, 'Closing a tab did not slide out');
    }
    await wait(() => rows().length === 3, 'Closed tab did not leave the sidebar');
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
    return { drag: true, keyboard: true, persisted: true, addAndRemove: true, drawerViews: true };
  } finally {
    if (saved === null) localStorage.removeItem('writeback.layout.1');
    else localStorage.setItem('writeback.layout.1', saved);
  }
})
