// With Vite running: swift scripts/webkit-smoke.swift scripts/aliases.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, getCM, mount, undo, unmount, Vim } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const root = '/Synthetic test/Aliases';
  const scope = `writeback.layout.1.vault:${root}`;
  const source = '# Mentions\n\n🎉 ai helps.\n';
  let stale = true;
  const items = [
    { summary: { id: 'ai', title: 'Artificial Intelligence', path: 'Topics/Artificial Intelligence.md', group: 'Workspace', modifiedMs: 0 }, text: '---\naliases: [AI, Artificial Intellect]\n---\n\n# Artificial Intelligence\n', revision: '1' },
    { summary: { id: 'source', title: 'Mentions', path: 'Mentions.md', group: 'Workspace', modifiedMs: 0 }, text: source, revision: '1' },
  ];
  mockIPC(async (command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Aliases' };
    if (command === 'vault_catalog') return { notes: items.map(item => item.summary), folders: ['Topics'] };
    if (command === 'read_note') return items.find(item => item.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_aliases') return [{ id: 'ai', aliases: ['AI', 'Artificial Intellect'] }];
    if (command === 'alias_mentions') return { hits: [{ id: 'source', title: 'Mentions', line: 3, column: 3, matched: 'ai', snippet: '🎉 ai helps.', revision: stale ? 'stale' : items[1].revision }], truncated: false };
    if (command === 'save_note') {
      const item = items.find(row => row.summary.id === args.id);
      item.text = args.text;
      return { ...item, revision: item.revision = String(+item.revision + 1) };
    }
  }, { shouldMockEvents: true });
  const backup = new Map([scope, `${scope}.expanded`].map(key => [key, localStorage.getItem(key)]));
  for (const key of backup.keys()) localStorage.removeItem(key);
  localStorage.setItem(scope, JSON.stringify({ modal: true }));
  const wait = async (test, message) => {
    for (let i = 0; i < 180; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(e => e.textContent.trim() === text);
  const view = () => { const dom = document.querySelector('#note-editor > .cm-editor'); return dom && EditorView.findFromDOM(dom); };
  const keypress = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  try {
    (await wait(() => button('Mentions.md', document.querySelector('.rail-dock')), 'Missing mentions note')).click();
    await wait(view, 'Missing editor');
    const append = typed => {
      const from = view().state.doc.length;
      view().dispatch({ changes: { from, insert: typed }, selection: { anchor: from + typed.length }, userEvent: 'input.type' });
    };
    Vim.handleKey(getCM(view()), 'i');
    append('[[AI');
    await wait(() => [...document.querySelectorAll('.cm-tooltip-autocomplete li')].find(e => e.textContent.includes('↪ Topics/Artificial Intelligence.md') && e.firstChild), 'Alias inline suggestion did not appear');
    await new Promise(resolve => setTimeout(resolve, 120));
    view().contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => view().state.sliceDoc().includes('[[Artificial Intelligence|AI]]'), 'Selecting the alias did not write the real destination');
    assert(!view().state.sliceDoc().includes('[[AI]]'), 'Stored a bare alias destination');
    while (view().state.sliceDoc() !== source && undo(view())) {}
    assert(view().state.sliceDoc() === source, 'Undo did not restore original source');
    keypress('p');
    const picker = await wait(() => document.querySelector('dialog[open][aria-label="Quick open"]'), 'Missing Quick Open');
    const input = picker.querySelector('input');
    input.value = 'AI'; input.dispatchEvent(new Event('input', { bubbles: true }));
    const alias = await wait(() => [...picker.querySelectorAll('.picker-items button')].find(e => e.querySelector('span')?.textContent === 'AI'), 'Quick Open did not find the alias');
    alias.click();
    await wait(() => view()?.state.sliceDoc().includes('# Artificial Intelligence'), 'Quick Open did not resolve alias to the real note');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', shiftKey: true, [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    const commands = await wait(() => document.querySelector('.command-palette[open]'), 'Missing command palette');
    button('Find Unlinked Alias Mentions', commands).click();
    const dialog = await wait(() => document.querySelector('dialog[open][aria-label="Unlinked alias mentions"]'), 'Missing mentions dialog');
    (await wait(() => button('Link', dialog), 'Missing link action')).click();
    await wait(() => dialog.querySelector('[role="alert"]')?.textContent.includes('changed'), 'Stale selection was not rejected');
    assert(view()?.state.sliceDoc() === source, 'Stale mention changed the note');
    stale = false;
    button('Refresh', dialog).click();
    (await wait(() => !dialog.querySelector('[role="alert"]') && !button('Link', dialog)?.disabled && button('Link', dialog), 'No fresh link result')).click();
    await wait(() => view()?.state.sliceDoc().includes('🎉 [[Artificial Intelligence|ai]] helps.'), 'Link action did not preserve the mention’s case and text');
    assert(!dialog.open || !dialog.isConnected, 'Mentions dialog did not dismiss');
    assert(undo(view()) && view().state.sliceDoc() === source, 'Linking a mention was not undoable');
    return { completion: true, quickOpen: true, mentions: true, source: true, undo: true };
  } finally {
    await unmount(app);
    for (const [k, value] of backup) value === null ? localStorage.removeItem(k) : localStorage.setItem(k, value);
  }
})
