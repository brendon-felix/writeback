// With Vite running: swift scripts/webkit-smoke.swift scripts/tags.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic test/Tags', name: 'Tags' };
  const note = { summary: { id: 'index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: '---\ntags: [reading]\n---\n\n# Index\n\nWorking through #Inbox/To-read.', revision: '1' };
  let requested = '';
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'list_notes') return [note.summary];
    if (command === 'vault_catalog') return { notes: [note.summary], folders: [] };
    if (command === 'read_note') return note;
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_tags') return [{ name: 'Inbox', count: 1 }, { name: 'Inbox/To-read', count: 1 }];
    if (command === 'query_notes') {
      requested = args.query;
      return { hits: [{ id: 'index', title: 'Index', group: 'Workspace', line: 7, column: 16, snippet: '#Inbox/To-read', ranges: [[0, 14]], titleRanges: [] }], truncated: false, highlights: [] };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = (selector) => document.querySelector(selector);
  const button = (label) => [...document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const filteredSearch = (tag) => wait(() => {
    const input = find('.note-search input');
    const query = `tag:#${tag}`;
    return input?.value === query && document.activeElement === input && input.selectionStart === query.length
      && input.selectionEnd === query.length && requested === query && find('.note-search [role=option]');
  }, `Search did not focus with the #${tag} filter and a caret after it`);
  try {
    (await wait(() => button('Index.md'), 'Missing note')).click();
    const tag = await wait(() => find('[data-tag="Inbox/To-read"]'), 'Missing rendered tag');
    if (tag.getAttribute('role') !== 'link' || !getComputedStyle(tag).textDecorationLine.includes('underline')) throw new Error('Inline tag did not look and behave like a link');
    tag.click();
    const childHit = await filteredSearch('Inbox/To-read');
    childHit.click();
    let view = await wait(() => find('#note-editor > .cm-editor') && EditorView.findFromDOM(find('#note-editor > .cm-editor')), 'Result did not open');
    await wait(() => view.state.selection.main.head === note.text.indexOf('#Inbox'), 'Result did not navigate to the tag');
    find('[data-tag="Inbox/To-read"]').click();
    await filteredSearch('Inbox/To-read');
    find('.note-search input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    const property = await wait(() => find('.wb-properties [aria-label="Find notes tagged #reading"]'), 'Missing clickable tag property');
    property.click();
    await filteredSearch('reading');
    find('.note-search input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    (await wait(() => find('.display-toggle[aria-label="Switch to Source"]'), 'Escape did not return to the note')).click();
    const sourceTag = await wait(() => find('.wb-source [data-tag="Inbox/To-read"]'), 'Tag lost its link in Source');
    sourceTag.focus();
    sourceTag.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await filteredSearch('Inbox/To-read');
    find('.note-search input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    const paletteInput = await wait(() => find('dialog[open] input'), 'Command palette did not open');
    paletteInput.value = 'Browse Tags';
    paletteInput.dispatchEvent(new Event('input', { bubbles: true }));
    const browse = await wait(() => [...document.querySelectorAll('dialog[open] [role=option], dialog[open] button')].find(row => row.textContent.includes('Browse Tags')), 'Palette did not offer Browse Tags');
    browse.click();
    (await wait(() => find('.tag-browser[open] button[aria-label="Collapse #Inbox"]'), 'Tag browser did not show a parent')).click();
    await wait(() => !find('button[aria-label="Find #Inbox/To-read"]'), 'Collapsing a parent did not hide its child');
    find('button[aria-label="Expand #Inbox"]').click();
    await wait(() => find('button[aria-label="Find #Inbox/To-read"]'), 'The child did not reappear');
    find('button[aria-label="Find #Inbox"]').click();
    await filteredSearch('Inbox');
    if (view.state.sliceDoc() !== note.text) throw new Error('Tag navigation changed the note');
    return { inline: true, nested: true, atCaret: true, property: true, sourceLink: true, searchFocus: true, sourcePreserved: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
