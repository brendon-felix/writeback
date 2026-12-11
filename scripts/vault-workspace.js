// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-workspace.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  mockWindows('main');
  let selected = { kind: 'none' };
  let next = null;
  let chosen = 0;
  let failSave = false;
  const alpha = { kind: 'folder', root: '/Synthetic test/Alpha', name: 'Alpha' };
  const beta = { kind: 'folder', root: '/Synthetic test/Beta', name: 'Beta' };
  const note = (id, title, path, text) => ({ summary: { id, title, path, group: 'Workspace', modifiedMs: 0 }, text, revision: '1' });
  const folders = {
    Alpha: [note('index', 'Index', 'Index.md', 'Start here\n\n[[Topics/Topic|Go to topic]]'), note('topic', 'Topic', 'Topics/Topic.md', 'Synthetic topic text')],
    Beta: [note('other', 'Other note', 'Other note.md', 'Unrelated vault')],
  };
  mockIPC((command, args) => {
    const notes = folders[selected.name] ?? [];
    if (command === 'get_workspace') return selected;
    if (command === 'choose_workspace') { chosen++; if (next) selected = next; return next; }
    if (command === 'list_notes') return notes.map(row => row.summary);
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'create_note') {
      if (selected !== alpha) throw new Error('Creating a note did not use the active vault');
      const created = note('untitled', 'Untitled', 'Untitled.md', '');
      notes.push(created);
      return created;
    }
    if (command === 'save_note') {
      if (failSave) throw new Error('Synthetic stale revision');
      const match = notes.find(row => row.summary.id === args.id);
      if (!match) throw new Error('The active vault changed before saving');
      match.text = args.text;
      return { ...match, revision: '2' };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const { mount, unmount } = await import('/node_modules/.vite/deps/svelte.js');
  const target = document.getElementById('app');
  const keys = ['writeback.layout.1.local-files', ...[alpha, beta].map(info => `writeback.layout.1.vault:${info.root}`)];
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  keys.forEach(key => localStorage.removeItem(key));
  const wait = async (test, message) => {
    for (let i = 0; i < 80; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(button => button.textContent.trim() === text);
  const rail = () => document.querySelector('.rail-dock');
  const editor = () => document.querySelector('.current-pane .cm-editor');
  const currentText = () => editor() && EditorView.findFromDOM(editor()).state.sliceDoc();
  let app = mount(Workspace, { target });
  try {
    const open = await wait(() => button('Open Folder as Vault…', document.querySelector('.new-tab') ?? document), 'Missing first-run vault action');
    await wait(() => document.querySelector('.new-tab .open-vault'), 'Missing onboarding button');
    assert(!editor(), 'An unconfigured workspace should not load preview notes');
    open.click();
    await wait(() => chosen === 1 && !document.querySelector('.workspace').inert, 'Cancel did not return to first-run state');
    assert(document.querySelector('.new-tab h1').textContent === 'Open a vault', 'Cancel should preserve the launcher');
    next = alpha;
    document.querySelector('.new-tab .open-vault').click();
    await wait(() => button('Alpha', rail()) && !document.querySelector('.workspace').inert, 'Vault name not visible');
    assert(button('Topic', rail()) && !editor(), 'Opening a vault should list nested notes without opening one implicitly');
    rail().querySelector('[aria-label="Quick open"]').click();
    const input = await wait(() => document.querySelector('dialog[open] [aria-label="Find a note"]'), 'Quick Open did not open');
    input.value = 'Topics/Topic';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const result = await wait(() => {
      const rows = [...document.querySelectorAll('.picker-items button')];
      return rows.length === 1 && rows[0].textContent.includes('Topics/Topic.md') && rows[0];
    }, 'Nested path did not match in Quick Open');
    result.click();
    await wait(() => currentText() === 'Synthetic topic text', 'Quick Open did not open the nested note');
    button('Index', rail()).click();
    const link = await wait(() => editor()?.querySelector('.wb-wiki'), 'Existing vault wikilink did not render');
    link.click();
    await wait(() => currentText() === 'Synthetic topic text', 'Existing vault wikilink did not resolve');
    button('New note', rail()).click();
    await wait(() => editor() && currentText() === '', 'New note did not open at the vault root');
    const view = EditorView.findFromDOM(editor());
    view.dispatch({ changes: { from: 0, insert: '# Exact Markdown\n' } });
    next = beta;
    failSave = true;
    button('Open Folder as Vault…', rail()).click();
    await wait(() => document.querySelector('.status-banner.error')?.textContent.includes('Save pending edits'), 'Failed save did not block vault switching');
    assert(chosen === 2 && selected === alpha, 'Vault switching proceeded after a failed save');
    failSave = false;
    button('Open Folder as Vault…', rail()).click();
    await wait(() => button('Beta', rail()) && !document.querySelector('.workspace').inert, 'Second vault did not open');
    assert(folders.Alpha.at(-1).text === '# Exact Markdown\n', 'Switch did not flush pending edits');
    await wait(() => !button('Topic', rail()) && !editor(), 'Previous vault notes leaked into this vault');
    next = alpha;
    button('Open Folder as Vault…', rail()).click();
    await wait(() => currentText() === '# Exact Markdown\n', 'Switching back did not restore the vault’s layout');
    await unmount(app);
    app = mount(Workspace, { target });
    await wait(() => currentText() === '# Exact Markdown\n', 'Relaunch did not reopen the selected vault and tab');
    return { onboarding: true, cancel: true, quickOpen: true, wiki: true, newNote: true, failedSave: true, flush: true, isolatedLayouts: true, restore: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
