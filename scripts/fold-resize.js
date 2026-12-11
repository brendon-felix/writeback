// With Vite running: swift scripts/webkit-smoke.swift scripts/fold-resize.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  mockWindows('main');
  const notes = ['welcome', 'course'].map(id => ({ id, title: id, group: 'Workspace', modifiedMs: 0 }));
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'preview' };
    if (command === 'list_notes') return notes;
    if (command === 'read_note') return { summary: notes.find(note => note.id === args.id), text: 'Intro\n\n# Section\n\nBody to fold\n\n- Parent\n  - Child', revision: '1' };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = 'writeback.layout.1';
  const saved = localStorage.getItem(key);
  const wait = async (test, message) => {
    for (let i = 0; i < 80; i++) {
      if (test()) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(message);
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const hit = (element, fraction = .5) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return document.elementFromPoint(left + width * fraction, top + height / 2);
  };
  localStorage.removeItem(key);
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const { mount, unmount } = await import('/node_modules/.vite/deps/svelte.js');
  const target = document.getElementById('app');
  let app;
  try {
    for (const lineNumbers of [false, true]) {
      target.style.width = lineNumbers ? '700px' : '100%';
      localStorage.setItem(key, JSON.stringify({ lineNumbers }));
      app = mount(Workspace, { target });
      const grip = () => document.querySelector('.editor-width-grip.left');
      const fold = () => document.querySelector('.wb-heading-fold');
      await wait(() => grip()?.style.left && fold(), 'Width and fold controls not ready');
      const foldBounds = fold().getBoundingClientRect();
      const gripBounds = grip().getBoundingClientRect();
      assert(gripBounds.right < foldBounds.left, `Width grip covers the heading fold button (${lineNumbers ? 'numbered' : 'unnumbered'}): ${gripBounds.right} >= ${foldBounds.left}`);
      assert(fold().contains(hit(fold(), .8)), `The fold button must receive pointer hits (${lineNumbers ? 'numbered' : 'unnumbered'}): ${JSON.stringify(foldBounds)} hit ${hit(fold(), .8)?.outerHTML.slice(0, 180)}`);
      assert(grip().contains(hit(grip())), 'The width grip must receive pointer hits');
      const listFold = document.querySelector('.wb-list-fold:not(.wb-heading-fold)');
      assert(listFold?.contains(hit(listFold)), 'The list disclosure button must receive pointer hits');
      const gutter = document.querySelector('.cm-gutters');
      if (lineNumbers) assert(gutter.getBoundingClientRect().left > gripBounds.right, 'The width grip must not cover the line numbers');
      hit(fold(), .8).closest('button').click();
      assert(fold().getAttribute('aria-expanded') === 'false', 'The heading must still fold');
      if (!lineNumbers) {
        const oldWidth = Number(grip().getAttribute('aria-valuenow'));
        grip().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
        await wait(() => Number(grip().getAttribute('aria-valuenow')) < oldWidth, 'The width grip must still resize the editor');
      }
      await unmount(app);
      app = undefined;
    }
    target.style.width = '100%';
    localStorage.setItem(key, JSON.stringify({
      activePane: 'left',
      panes: { id: 'split', axis: 'x', ratio: .5, first: { id: 'left', note: 'welcome' }, second: { id: 'right', note: 'course' } },
    }));
    app = mount(Workspace, { target });
    const rightFold = () => document.querySelector('[aria-label="Pane: course"] .wb-heading-fold');
    const divider = () => document.querySelector('.pane-divider.vertical');
    await wait(() => rightFold() && document.querySelectorAll('.cm-content').length === 2, 'Split layout was not restored');
    assert(divider().getBoundingClientRect().right < rightFold().getBoundingClientRect().left, 'The split divider covers the right heading fold button');
    assert(rightFold().contains(hit(rightFold(), .15)), 'The full split-pane fold button must receive pointer hits');
    assert(divider().contains(hit(divider())), 'The split divider must receive pointer hits');
    return { solo: true, numbered: true, split: true };
  } finally {
    if (app) await unmount(app);
    target.style.removeProperty('width');
    if (saved === null) localStorage.removeItem(key);
    else localStorage.setItem(key, saved);
  }
})
