// With Vite running, run against /scripts/webkit-fixture.html or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, undo, unmount } = await import('/scripts/editor-smoke.ts');
  const storage = 'writeback.layout.1';
  const backup = localStorage.getItem(storage);
  localStorage.setItem(storage, JSON.stringify({ active: 'dirty', tabs: ['left', 'dirty', 'right'], modal: false }));
  const notes = new Map(['left', 'dirty', 'right'].map(id => [id, {
    summary: { id, title: id, group: 'Workspace', modifiedMs: 0 }, text: `Original ${id}`, revision: '1',
  }]));
  let saving, releaseRead;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'preview' };
    if (command === 'list_notes') return [...notes.values()].map(note => note.summary);
    if (command === 'read_note') {
      if (args.id === 'right') return new Promise(resolve => { releaseRead = () => resolve(notes.get(args.id)); });
      return notes.get(args.id);
    }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'save_note') return new Promise((resolve, reject) => {
      saving = { reject, complete() {
        const note = { ...notes.get(args.id), text: args.text, revision: '2' };
        notes.set(args.id, note);
        saving = undefined;
        resolve(note);
      } };
    });
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const wait = async (test, message) => {
    for (let i = 0; i < 90; i++) { const result = test(); if (result) return result; await frame(); }
    throw new Error(message);
  };
  const assert = (result, message) => { if (!result) throw new Error(message); };
  const rows = () => [...document.querySelectorAll('.rail-dock [data-tab-id]')];
  const row = id => rows().find(row => row.dataset.tabId === id);
  const order = () => rows().map(row => row.dataset.tabId).join();
  const editor = () => {
    const node = document.querySelector('#note-editor > .cm-editor');
    return node && EditorView.findFromDOM(node);
  };
  const layout = () => JSON.parse(localStorage.getItem(storage));
  const app = mount(Workspace, { target: document.getElementById('app') });
  try {
    const first = await wait(editor, 'Initial note missing');
    first.dispatch({ changes: { from: 0, insert: 'Draft: ' }, selection: { anchor: 3 } });
    row('dirty').querySelector('.tab-close').click();
    await wait(() => saving, 'Close did not start a save');
    await frame();
    assert(order() === 'left,right', 'Closing a tab waited for the pending save');
    await wait(() => releaseRead, 'The next tab did not start loading while the save was pending');
    releaseRead();
    await wait(() => editor()?.state.sliceDoc() === 'Original right', 'The next tab waited for the pending save');
    row('left').querySelector('.tab-close').click();
    await wait(() => order() === 'right', 'Could not close another tab while saving');
    saving.reject(new Error('Synthetic stale revision'));
    saving = undefined;
    await wait(() => order() === 'dirty,right' && document.querySelector('[role="alert"]')?.textContent.includes('Synthetic stale revision'), 'Failed save did not restore just the closed tab');
    assert(editor().state.sliceDoc() === 'Original right', 'Failure stole focus from the next tab');
    row('dirty').querySelector('.tab-main').click();
    const reopened = await wait(() => editor()?.state.sliceDoc() === 'Draft: Original dirty' && editor(), 'Restored tab lost the draft');
    assert(reopened.state.selection.main.head === 3 && undo(reopened) && reopened.state.sliceDoc() === 'Original dirty', 'Restored draft lost its selection or undo history');
    reopened.dispatch({ changes: { from: 0, insert: 'Saved: ' } });
    row('dirty').querySelector('.tab-close').click();
    await wait(() => saving && order() === 'right', 'Retry did not close the tab immediately');
    saving.complete();
    await frame();
    assert(order() === 'right' && layout().tabs.join() === 'right' && notes.get('dirty').text === 'Saved: Original dirty', 'Successful save did not finalize the close');
    return { optimisticClose: true, concurrentClose: true, rollback: true, draftAndUndo: true, retry: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(storage); else localStorage.setItem(storage, backup);
  }
})
