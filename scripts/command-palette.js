// With Vite running, run against /scripts/webkit-fixture.html or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, getCM, Vim, mount, undo, unmount } = await import('/scripts/editor-smoke.ts');
  const { aliasesIn } = await import('/src/aliases.ts');
  mockWindows('main');
  const root = '/Synthetic test/Palette';
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'vault-first', tabs: ['vault-first'], modal: false, live: false }));
  const notes = ['First', 'Target'].map(title => ({ id: `vault-${title.toLowerCase()}`, title, path: `${title}.md`, group: 'Workspace', modifiedMs: 0 }));
  const original = '---\naliases: [Existing]\n---\n\nRead [this]';
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Palette' };
    if (command === 'vault_catalog') return { notes, folders: [] };
    if (command === 'read_note' || command === 'save_note') return { summary: notes.find(note => note.id === args.id), text: args.text ?? original, revision: '1' };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_vault_attachments') return [];
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, reason) => {
    for (let i = 0; i < 120; i++) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const set = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const command = async query => {
    await wait(() => !document.querySelector('dialog[open]'), `Previous dialog still open before ${query}`);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'P', code: 'KeyP', shiftKey: true, [accel]: true, bubbles: true }));
    const input = await wait(() => document.querySelector('.command-palette[open] input'), 'Palette did not open');
    assert(input === document.activeElement, 'Palette did not focus the search field');
    set(input, query);
    await wait(() => document.querySelector('.command-palette [role=option]'), `No command matched ${query}`);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => !document.querySelector('.command-palette[open]'), 'Palette did not dismiss');
  };
  try {
    const view = EditorView.findFromDOM(await wait(() => document.querySelector('#note-editor > .cm-editor'), 'Missing editor'));
    view.focus();
    await command('markdown link');
    await wait(() => view.state.sliceDoc().includes('[link text](url)'), 'Empty Markdown link was not inserted');
    assert(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) === 'link text' && undo(view), 'Link label placeholder or undo is missing');
    const start = original.indexOf('[this]');
    view.dispatch({ selection: { anchor: start, head: original.length } });
    await command('markdown link');
    await wait(() => view.state.sliceDoc().endsWith('[\\[this\\]](url)'), 'Selection was not wrapped and escaped');
    assert(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) === 'url' && undo(view), 'URL placeholder or undo is missing');
    view.dispatch({ selection: { anchor: original.length } });
    await command('wiki link');
    const match = await wait(() => [...document.querySelectorAll('.picker[open] .picker-items button')].find(button => button.textContent.includes('Target')), 'No wikilink destination');
    match.click();
    await wait(() => view.state.sliceDoc().endsWith('[[Target.md|Target]]'), 'Wikilink not inserted');
    await command('add alias');
    const alias = await wait(() => view.dom.querySelector('.wb-property-form[aria-label="Add alias"]'), 'Inline alias row did not open');
    set(alias.querySelector('input'), 'New Name');
    alias.querySelector('[type=submit]').click();
    await wait(() => aliasesIn(view.state.sliceDoc()).join() === 'Existing,New Name', 'Alias did not append to existing list');
    await command('add property');
    const property = await wait(() => view.dom.querySelector('.wb-property-form[aria-label="Add property"]'), 'Inline property row did not open');
    [...property.querySelectorAll('button')].find(button => button.textContent === 'Cancel').click();
    await command('line numbers');
    await wait(() => view.dom.querySelector('.cm-lineNumbers'), 'Line numbers did not turn on');
    await command('live preview');
    await wait(() => !view.dom.classList.contains('wb-source'), 'Live Preview did not turn on');
    await command('source mode');
    await wait(() => view.dom.classList.contains('wb-source'), 'Source mode did not turn on');
    const display = document.querySelector('.display-toggle');
    const checkToggle = label => assert(!display.textContent.trim() && display.querySelector('svg') && display.title === label && display.getAttribute('aria-label') === label, `Missing icon-only ${label} action`);
    assert(document.querySelectorAll('.display-toggle').length === 1 && !document.querySelector('.note-actions, .editor-mode'), 'Expected a single display control and no bottom toolbar');
    const pane = display.closest('.note-pane').getBoundingClientRect();
    const button = display.getBoundingClientRect();
    assert(Math.abs(pane.bottom - button.bottom - 20) < 1 && Math.abs(pane.right - button.right - 20) < 1, 'Display toggle is not in the bottom-right corner');
    checkToggle('Switch to Live Preview');
    display.click();
    await wait(() => !view.dom.classList.contains('wb-source'), 'Corner toggle did not switch to Live Preview');
    checkToggle('Switch to Source');
    display.click();
    await wait(() => view.dom.classList.contains('wb-source'), 'Corner toggle did not switch back to Source');
    await command('insert attachment');
    const attachment = await wait(() => document.querySelector('.attachment-picker[open]'), 'Attachment picker did not open');
    attachment.dispatchEvent(new Event('cancel', { cancelable: true }));
    await wait(() => !document.querySelector('.attachment-picker[open]'), 'Attachment picker did not close');
    await command('enable vim');
    await wait(() => getCM(view), 'Vim did not turn on');
    await command('disable vim');
    await wait(() => !getCM(view), 'Vim did not turn off');
    await command('enable vim');
    const cm = await wait(() => getCM(view), 'Vim did not turn back on');
    Vim.handleKey(cm, ':', 'user');
    const prompt = await wait(() => document.querySelector('.wb-vim-command-prompt input'), 'Vim command prompt did not open');
    set(prompt, 'add alias');
    const vimAlias = document.querySelector('.wb-vim-command-list [role=option]');
    assert(vimAlias?.textContent.includes('Add Alias'), 'Vim prompt did not share the palette registry');
    vimAlias.click();
    await wait(() => view.dom.querySelector('.wb-property-form[aria-label="Add alias"]'), 'Vim did not run the shared alias command');
    return { palette: true, markdownLink: true, wikilink: true, alias: true, property: true, lineNumbers: true, modes: true, attachment: true, vim: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
