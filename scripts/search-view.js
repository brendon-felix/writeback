// With Vite running: swift scripts/webkit-smoke.swift scripts/search-view.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic/Search', name: 'Search' };
  const texts = {
    Garden: '# Garden\n\nPlant the **lan**tern flowers by the lantern path.\n\n- [ ] Buy a lantern',
    Lantern: '# Lantern\n\nA short note about light.',
    Harbor: '# Harbor\n\nBoats return at dusk.\n\n> The lantern on the pier stays lit.\n\n| Item | Count |\n| --- | --- |\n| Lantern | 4 |',
    Workshop: '# Workshop\n\nTools, paint and a broken lantern.\n\n```js\nconst lantern = true;\n```',
  };
  const notes = Object.entries(texts).map(([title, text], i) => ({ summary: { id: `vault-${title}`, title, path: `${title}.md`, group: 'Workspace', modifiedMs: i + 1 }, text, revision: '1' }));
  const requests = [];
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { notes: notes.map(note => note.summary), folders: [] };
    if (command === 'read_note') return notes.find(note => note.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'popup_context_menu') throw new Error('Use the browser popup');
    if (command === 'query_notes') {
      requests.push(args);
      const term = args.query.split(' ')[0];
      const ranges = text => [...text.matchAll(new RegExp(term, args.matchCase ? 'g' : 'gi'))].map(match => [match.index, match.index + term.length]);
      const hits = notes.flatMap(({ summary, text }) => {
        const base = { id: summary.id, title: summary.title, group: 'Workspace', titleRanges: ranges(summary.title) };
        return [...base.titleRanges.length ? [{ ...base, line: 1, column: 2, snippet: '', ranges: [] }] : [],
          ...text.split('\n').flatMap((line, i) => i && ranges(line).length ? [{ ...base, line: i + 1, column: ranges(line)[0][0], snippet: line, ranges: ranges(line) }] : [])];
      });
      return { hits, truncated: false, highlights: [{ kind: 'text', text: term, matchCase: args.matchCase }] };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const find = selector => document.querySelector(selector);
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 150; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const accel = navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey';
  const input = () => find('.note-search input');
  const type = text => { input().value = text; input().dispatchEvent(new Event('input', { bubbles: true })); };
  const escape = () => input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const choose = async (trigger, label) => {
    find(trigger).click();
    const row = await wait(() => [...document.querySelectorAll('.note-menu[open] button')].find(button => button.textContent.trim() === label), `Missing ${label}`);
    row.click();
  };
  const marks = selector => [...document.querySelectorAll(`${selector} mark.search-match`)].map(mark => mark.textContent.toLowerCase());
  let app = mount(Workspace, { target: document.getElementById('app') });
  try {
    (await wait(() => [...document.querySelectorAll('.vault-tree button')].find(row => row.textContent.trim() === 'Garden.md'), 'Vault did not load')).click();
    await wait(() => find('.cm-content'), 'Note did not open');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, [accel]: true, bubbles: true }));
    await wait(() => input() && document.activeElement === input(), 'Search did not open and focus');
    assert(!document.querySelector('dialog[open]') && find('.note-pane .note-search'), 'Search is not in the main panel');
    type('lantern');
    await wait(() => document.querySelectorAll('.search-list [role=option]').length >= 6, 'No list results');
    const listMarks = marks('.search-list');
    assert(listMarks.length >= 6 && listMarks.every(text => text === 'lantern'), 'List matches are not highlighted');
    const field = find('.search-field').getBoundingClientRect(), bar = find('.window-bar').getBoundingClientRect(), results = find('.search-results').getBoundingClientRect();
    assert(field.top >= bar.bottom - 1 && field.bottom <= results.top, 'The search field overlaps the title bar or results');

    find('[aria-label="Show as gallery"]').click();
    await wait(() => document.querySelectorAll('.search-gallery [data-gallery-note]').length === 4, 'No gallery cards');
    assert(marks('.search-gallery').length >= 6, 'Gallery titles and matching lines are not highlighted');
    if (CSS.highlights) await wait(() => {
      const found = [...CSS.highlights.get('search-match') ?? []].map(range => range.toString().toLowerCase());
      return found.length >= 6 && found.every(text => text === 'lantern') && [...CSS.highlights.get('search-match')].some(range => range.startContainer !== range.endContainer);
    }, 'Gallery previews are not highlighted, including across formatting');

    await choose('.search-sort', 'Modified time (new to old)');
    await wait(() => requests.at(-1).sort === 'modified-desc', 'Sort was not applied');
    find('[aria-label="Match case"]').click();
    await wait(() => requests.at(-1).matchCase === true, 'Match case was not applied');
    find('[aria-label="Match case"]').click();
    input().setSelectionRange(7, 7);
    await choose('[aria-label="Add search filter"]', 'Same line (line:)');
    await wait(() => input().value === 'lantern line:()' && document.activeElement === input() && input().selectionStart === 14, 'Filter was not inserted with the caret inside');
    type('lantern');
    await wait(() => requests.at(-1).query === 'lantern' && !requests.at(-1).matchCase && find('[data-gallery-note="vault-Harbor"] [data-hit]'), 'Gallery did not refresh');
    find('[data-gallery-note="vault-Harbor"] [data-hit]').click();
    await wait(() => find('.cm-content')?.textContent.includes('Boats'), 'Card did not open its note');
    find('[aria-label="Back"], [title^="Back"]').click();
    await wait(() => input()?.value === 'lantern' && find('.search-gallery [data-gallery-note]'), 'Back did not restore the search');
    await new Promise(resolve => setTimeout(resolve, 200));
    await unmount(app);
    app = mount(Workspace, { target: document.getElementById('app') });
    await wait(() => input()?.value === 'lantern' && find('.search-gallery [data-gallery-note]') && find('.search-sort').textContent.includes('new to old'), 'Relaunch did not restore the search, layout and sort');
    find('[aria-label="Show as list"]').click();
    await wait(() => find('.search-list [role=option]'), 'List did not return');
    escape();
    await wait(() => input() && !input().value || !input(), 'Escape did not leave or clear the search');
    return { panel: true, listHighlights: true, galleryHighlights: true, highlightApi: !!CSS.highlights, sort: true, matchCase: true, filters: true, back: true, relaunch: true };
  } finally {
    await unmount(app);
    if (!globalThis.keepSearchLayout) { if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup); }
  }
})
