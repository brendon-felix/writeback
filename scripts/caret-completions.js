// With Vite running: swift scripts/webkit-smoke.swift scripts/caret-completions.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const root = '/Synthetic test/Caret suggestions';
  const scope = `writeback.layout.1.vault:${root}`;
  const note = (id, title, path, text, attachment = false) => ({
    summary: { id, title, path, group: 'Workspace', modifiedMs: 0, attachment }, text, revision: '1',
  });
  const items = [note('source', 'Source', 'Source.md', ''), note('alpha', 'Alpha', 'Alpha.md', '# Alpha'),
    note('beta', 'Beta', 'Beta.md', '# Beta'), note('vault-image', 'Diagram.png', 'Assets/Diagram.png', '', true)];
  let draftOverlay;
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Caret suggestions' };
    if (command === 'vault_catalog') return { notes: items.map(item => item.summary), folders: ['Assets'] };
    if (command === 'read_note') return items.find(item => item.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_aliases') return [{ id: 'beta', aliases: ['Second Note', 'Second Alias'] }];
    if (command === 'list_tags') {
      draftOverlay = args.drafts.source;
      return [{ name: 'work/project', count: 3 }];
    }
    if (command === 'save_note') {
      const item = items.find(row => row.summary.id === args.id);
      item.text = args.text;
      item.revision = String(+item.revision + 1);
      return item;
    }
  }, { shouldMockEvents: true });
  const backup = new Map([scope, `${scope}.expanded`].map(key => [key, localStorage.getItem(key)]));
  for (const key of backup.keys()) localStorage.removeItem(key);
  localStorage.setItem(scope, JSON.stringify({ modal: false, live: true, recent: ['beta', 'alpha'] }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  try {
    (await wait(() => [...document.querySelectorAll('.rail-dock button')].find(button => button.textContent.trim() === 'Source.md'), 'Missing source note')).click();
    const view = await wait(() => {
      const editor = document.querySelector('#note-editor > .cm-editor');
      return editor && EditorView.findFromDOM(editor);
    }, 'Missing source editor');
    view.focus();
    const rows = () => [...view.dom.querySelectorAll('.wb-caret-completions li')];
    const choice = (label) => rows().find(row => row.querySelector('.cm-completionLabel')?.textContent === label);
    const press = (key) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const type = async (char, expected) => {
      document.execCommand('insertText', false, char);
      try { await wait(() => view.state.sliceDoc() === expected, `Unexpected source after typing ${char}`); }
      catch (error) { throw new Error(`${error.message}: ${JSON.stringify(view.state.sliceDoc())}`); }
    };
    await type('[', '[]');
    await type('[', '[[]]');
    await wait(() => choice('Beta') && choice('Second Note') && choice('Second Alias'), 'Missing recent note or aliases in the empty wikilink popup');
    if (rows()[0] !== choice('Beta')) throw new Error('Recent note was not shown first');
    const alias = choice('Second Note');
    if (alias.querySelector('.cm-completionDetail')?.textContent !== '↪ Beta.md') throw new Error('Alias did not identify its destination');
    alias.dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    const linked = '[[Beta|Second Note]]';
    await wait(() => view.state.sliceDoc() === linked, 'Click did not insert the note target with the alias as its label');
    press('Enter');
    await type('!', linked + '\n!');
    await type('[', linked + '\n![]');
    await type('[', linked + '\n![[]]');
    await wait(() => choice('Diagram.png'), 'Missing embed attachment');
    choice('Diagram.png').dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
    const embedded = linked + '\n![[/Assets/Diagram.png]]';
    await wait(() => view.state.sliceDoc() === embedded, 'Embed choice did not reuse the wiki closers');
    (await wait(() => document.querySelector('.display-toggle[aria-label="Switch to Source"]'), 'Missing source toggle')).click();
    await wait(() => view.dom.classList.contains('wb-source'), 'Editor did not switch to Source');
    view.dispatch({ changes: { from: embedded.length, insert: '\n' }, selection: { anchor: embedded.length + 1 } });
    view.focus();
    await type('#', embedded + '\n#');
    await wait(() => choice('#work/project'), 'Missing vault tag');
    if (draftOverlay !== embedded + '\n') throw new Error('The active tag leaked into the indexed draft text');
    press('Tab');
    await wait(() => view.state.sliceDoc() === embedded + '\n#work/project', 'Tab did not insert a tag');
    return { recent: true, aliases: true, embed: true, tag: true, sourceAndLive: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
