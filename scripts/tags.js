// With Vite running: swift scripts/webkit-smoke.swift scripts/tags.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic test/Tags', name: 'Tags' };
  const note = { summary: { id: 'index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: '# Index\n\nWorking through #Inbox/To-read.', revision: '1' };
  let requested = '';
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'list_notes') return [note.summary];
    if (command === 'vault_catalog') return { notes: [note.summary], folders: [] };
    if (command === 'read_note') return note;
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_tags') return [{ name: 'Inbox', count: 1 }, { name: 'Inbox/To-read', count: 1 }];
    if (command === 'search_notes') {
      requested = args.query;
      return { hits: [{ id: 'index', title: 'Index', group: 'Workspace', line: 3, column: 16, snippet: '#Inbox/To-read' }], truncated: false };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = (selector) => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  try {
    (await wait(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Index.md'), 'Missing note')).click();
    const tag = await wait(() => find('[data-tag="Inbox/To-read"]'), 'Missing rendered tag');
    tag.click();
    const childHit = await wait(() => find('.note-search[open] [role=option]'), 'Inline tag did not open search');
    if (requested !== 'tag:#Inbox/To-read') throw new Error(`Unexpected query: ${requested}`);
    childHit.click();
    const view = EditorView.findFromDOM(find('.current-pane .cm-editor'));
    await wait(() => view.state.selection.main.head === note.text.indexOf('#Inbox'), 'Result did not navigate to the tag');
    find('button[aria-label="Browse tags"]').click();
    (await wait(() => find('.tag-browser[open] button[aria-label="Collapse #Inbox"]'), 'Tag browser did not show a parent')).click();
    if (find('button[aria-label="Find #Inbox/To-read"]')) throw new Error('Collapsing a parent did not hide its child');
    find('button[aria-label="Expand #Inbox"]').click();
    await wait(() => find('button[aria-label="Find #Inbox/To-read"]'), 'The child did not reappear');
    find('button[aria-label="Find #Inbox"]').click();
    await wait(() => requested === 'tag:#Inbox' && find('.note-search[open] [role=option]'), 'Parent did not search its subtree');
    if (view.state.sliceDoc() !== note.text) throw new Error('Tag navigation changed the note');
    return { inline: true, nested: true, search: true, source: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
