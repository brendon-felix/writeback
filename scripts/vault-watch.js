// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-watch.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const root = '/Synthetic/Vault Watch';
  const note = (id, path, text, modifiedMs = 1) => ({
    summary: { id, path, title: path.split('/').pop().replace(/\.md$/, ''), group: 'Workspace', modifiedMs },
    revision: String(modifiedMs), text,
  });
  let files = [note('vault-home', 'Home.md', 'Before external edit')];
  let reads = 0;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Vault Watch' };
    if (command === 'vault_catalog') { reads++; return { notes: files.map(file => file.summary), folders: ['Nested'] }; }
    if (command === 'read_note') return files.find(file => file.summary.id === args.id);
    if (command === 'save_note') throw Error('File changed outside Writeback');
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'vault-home', tabs: ['vault-home'], rail: true, railView: 'files', live: false, modal: false }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 180; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw Error(message);
  };
  const assert = (value, message) => { if (!value) throw Error(message); };
  const view = () => { const editor = find('#note-editor > .cm-editor'); return editor && EditorView.findFromDOM(editor); };
  const change = () => emit('vault-files-changed', root);
  const gallery = path => find(`[data-gallery-folder="${path}"]`);
  const card = id => find(`[data-gallery-note="${id}"]`);
  try {
    await wait(() => view()?.state.sliceDoc() === 'Before external edit', 'Initial editor not ready');
    const before = reads;
    await emit('vault-files-changed', '/Different vault');
    await new Promise(resolve => setTimeout(resolve, 125));
    assert(reads === before, 'Another vault triggered a refresh');

    files = [note('vault-home', 'Home.md', 'After external edit', 2), note('vault-copy', 'Nested/Copied.md', 'Copied in Finder', 3)];
    await change();
    await wait(() => view()?.state.sliceDoc() === 'After external edit', 'Clean open note did not reload');
    find('.rail-gallery').click();
    (await wait(() => gallery('Nested'), 'Missing nested folder')).click();
    await wait(() => card('vault-copy')?.textContent.includes('Copied in Finder'), 'Copied file did not appear in Gallery');

    files = [files[0], note('vault-moved', 'Nested/Moved.md', 'Moved in Finder', 4)];
    await change();
    await wait(() => !card('vault-copy') && card('vault-moved')?.textContent.includes('Moved in Finder'), 'Moved file did not replace the old Gallery card');
    files = [files[0], note('vault-moved', 'Nested/Moved.md', 'Edited in Finder', 5)];
    await change();
    await wait(() => card('vault-moved')?.textContent.includes('Edited in Finder'), 'Changed file did not refresh its Gallery excerpt');
    files = [files[0]];
    await change();
    await wait(() => !card('vault-moved'), 'Deleted file stayed in Gallery');

    find('[aria-label="Show files"]').click();
    (await wait(() => find('[data-tree-path="Home.md"]'), 'Missing Home row')).click();
    const draft = await wait(view, 'Missing editor after returning from Gallery');
    draft.dispatch({ changes: { from: 0, to: draft.state.doc.length, insert: 'Unwritten draft' } });
    files = [note('vault-home', 'Home.md', 'A conflicting disk edit', 6), note('vault-new', 'Created.md', 'New file', 7)];
    await change();
    await wait(() => find('[data-tree-path="Created.md"]'), 'Created file did not appear in Files');
    assert(view()?.state.sliceDoc() === 'Unwritten draft', 'External edit replaced the dirty buffer');
    files = [files[1]];
    await change();
    await wait(() => !find('[data-tree-path="Home.md"]'), 'Deleted file stayed in Files');
    assert(view()?.state.sliceDoc() === 'Unwritten draft', 'External deletion closed the dirty buffer');
    return { copy: true, move: true, edit: true, deletion: true, dirtyDraft: true, unrelatedVaultIgnored: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
