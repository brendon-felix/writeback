// With Vite running: swift scripts/webkit-smoke.swift scripts/missing-links.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic/Pending links', name: 'Pending links' };
  const note = (path, text) => ({
    summary: { id: `vault-${path}`, path, title: path.split('/').at(-1).replace(/\.md$/, ''), group: 'Workspace', modifiedMs: 1 }, text, revision: '1',
  });
  const markdown = '# Source\n\nSee [[Draft Note|draft]], [the next note](Second%20Draft.md), [[Externally Added]], [[Missing.png]], and [[Elsewhere/Skipped]].';
  const source = note('Topics/Source.md', markdown);
  const items = [source];
  const calls = [];
  mockIPC(async (command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: ['Topics'], notes: items.map(item => item.summary) };
    if (command === 'read_note') return items.find(item => item.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'create_note') {
      calls.push({ folder: args.folder, name: args.name, defaultFolder: args.defaultFolder });
      const path = [args.folder ?? args.defaultFolder, args.name].filter(Boolean).join('/');
      if (items.some(item => item.summary.path === path)) throw new Error('Already exists');
      const created = note(path, args.text ?? '');
      items.push(created);
      return created;
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const previous = localStorage.getItem(key);
  const locationKey = `${key}.file-locations`;
  const previousLocation = localStorage.getItem(locationKey);
  localStorage.setItem(locationKey, JSON.stringify({ notes: { mode: 'specified', path: 'Inbox/New' } }));
  localStorage.setItem(key, JSON.stringify({ active: source.summary.id, tabs: [source.summary.id], live: true, modal: false }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const editor = () => document.querySelector('#note-editor > .cm-editor');
  const doc = () => editor() && EditorView.findFromDOM(editor()).state.sliceDoc();
  const link = target => [...(editor()?.querySelectorAll('[data-note]') ?? [])].find(el => el.dataset.note === target);
  const back = () => document.querySelector('[aria-label="View history"] button[aria-label="Back"]');
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const opened = title => document.querySelector('.breadcrumbs .note-title')?.textContent?.trim() === `${title}.md` && doc() === '';
  try {
    const pending = await wait(() => link('Draft Note'), 'Missing clickable draft link');
    assert(pending.classList.contains('wb-wiki-unresolved'), 'Missing note was not marked unresolved');
    pending.click();
    pending.click(); // A second activation while refreshing must not start another create.
    await wait(() => calls.length > 0, 'Click did not create the missing note');
    await wait(() => opened('Draft Note'), 'Created note did not open');
    assert(JSON.stringify(calls[0]) === JSON.stringify({ name: 'Draft Note.md', defaultFolder: 'Inbox/New' }), 'Used the display alias or ignored the configured folder');

    back().click();
    await wait(() => doc() === markdown && link('Draft Note') && !link('Draft Note').classList.contains('wb-wiki-unresolved'), 'Returning lost the source or did not resolve the link');
    link('Draft Note').click();
    await wait(() => opened('Draft Note'), 'Could not follow the newly resolved link');
    assert(calls.length === 1, 'Following a resolved link tried to create it again');
    back().click();
    const local = await wait(() => link('Second Draft.md'), 'Missing relative Markdown link');
    local.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => opened('Second Draft'), 'Keyboard activation did not create and open the Markdown link destination');
    assert(JSON.stringify(calls[1]) === JSON.stringify({ folder: 'Topics', name: 'Second Draft.md' }), 'Relative link did not reuse the source folder and filename');
    back().click();
    await wait(() => doc() === markdown && link('Missing.png') && link('Elsewhere/Skipped'), 'Source did not return after creating the Markdown link');
    link('Missing.png').click();
    link('Elsewhere/Skipped').click();
    await new Promise(resolve => requestAnimationFrame(resolve));
    assert(calls.length === 2 && doc() === markdown, 'An attachment or link targeting another directory created a note');

    const stale = link('Externally Added');
    assert(stale?.classList.contains('wb-wiki-unresolved'), 'Expected an unresolved link before the catalog refreshed');
    items.push(note('Archive/Externally Added.md', 'Already on disk.'));
    stale.click();
    await wait(() => doc() === 'Already on disk.', 'Link did not open the existing note after refreshing the catalog');
    assert(calls.length === 2, 'An existing note was duplicated after refreshing the catalog');
    return { wiki: true, markdown: true, alias: true, sibling: true, resolved: true, guarded: true, refreshed: true };
  } finally {
    await unmount(app);
    if (previous === null) localStorage.removeItem(key); else localStorage.setItem(key, previous);
    if (previousLocation === null) localStorage.removeItem(locationKey); else localStorage.setItem(locationKey, previousLocation);
  }
})
