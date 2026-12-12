// With Vite running, run against /scripts/webkit-fixture.html or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { tabIdleMs } = await import('/src/tab-lifecycle.ts');
  const key = 'writeback.layout.1';
  const backup = localStorage.getItem(key);
  const originalNow = Date.now;
  const now = Date.now();
  let clock = now;
  Date.now = () => clock;
  const notes = new Map(['first', 'other', 'stale', 'pinned', 'quick', 'search', 'dirty', 'new'].map(id =>
    [id, { summary: { id, title: id, group: 'Workspace', modifiedMs: 0 }, text: id === 'new' ? '' : `Text of ${id}`, revision: '1' }]));
  let rejectSave;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'preview' };
    if (command === 'list_notes') return [...notes.values()].map(note => note.summary);
    if (command === 'read_note') return notes.get(args.id);
    if (command === 'create_note') return notes.get('new');
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'popup_context_menu') throw new Error('Use the browser popup');
    if (command === 'save_note' && args.id === 'dirty') return new Promise((_, reject) => { rejectSave = reject; });
    if (command === 'search_notes') return { hits: notes.has(args.query) ? [{ ...notes.get(args.query).summary, line: 1, column: 3, snippet: args.query }] : [], truncated: false };
  }, { shouldMockEvents: true });
  // A layout saved before split panes were removed.
  const ids = ['first', 'other', 'stale', 'pinned'];
  localStorage.setItem(key, JSON.stringify({
    active: 'first', tabs: ids, recent: ['stale'], activePane: 'left', modal: false, live: false,
    tabActivity: Object.fromEntries(ids.map(id => [id, { lastUsed: id === 'other' ? now : now - tabIdleMs, pinned: id === 'pinned' }])),
    panes: { id: 'pair', axis: 'x', ratio: .5, first: { id: 'left', note: 'first' }, second: { id: 'right', note: 'other' } },
  }));
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const target = document.getElementById('app');
  const wait = async (test, reason) => {
    for (let i = 0; i < 120; i++) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const layout = () => JSON.parse(localStorage.getItem(key));
  const dock = selector => document.querySelector(`.rail-dock ${selector}`);
  const tab = id => dock(`[data-tab-id="${id}"] .tab-main`);
  const view = () => {
    const node = document.querySelector('#note-editor > .cm-editor');
    return node && EditorView.findFromDOM(node);
  };
  const show = id => wait(() => layout().active === id && view()?.state.sliceDoc().startsWith(notes.get(id).text), `Did not open ${id}`);
  const type = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const quickOpen = async (id, separate = false) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', code: 'KeyP', [accel]: true, bubbles: true, cancelable: true }));
    const input = await wait(() => document.querySelector('dialog[open] [aria-label="Find a note"]'), 'Quick Open did not appear');
    type(input, id);
    await wait(() => document.querySelector('dialog[open] #choice-0')?.textContent.includes(id), `No Quick Open match for ${id}`);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, [accel]: separate }));
    await show(id);
  };
  const search = async id => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F', code: 'KeyF', shiftKey: true, [accel]: true, bubbles: true }));
    const input = await wait(() => document.querySelector('.note-search[open] input'), 'Search did not appear');
    type(input, id);
    const hit = await wait(() => document.querySelector('#note-hit-0'), `No search match for ${id}`);
    hit.click();
    await show(id);
  };
  const menu = async (id, action) => {
    tab(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const button = await wait(() => [...document.querySelectorAll('.note-menu[open] button')].find(button => button.textContent.trim() === action), `No ${action} menu item`);
    button.click();
  };
  const app = mount(Workspace, { target });
  try {
    await show('first');
    assert(!document.querySelector('.window-bar [aria-label="Workspace tools"], .note-actions :is([aria-label="Insert wikilink"], [aria-label="Add file property"], [aria-label="Line numbers"])'), 'Removed toolbar buttons are still present');
    assert(layout().tabs.join() === 'first,other,pinned' && !tab('stale'), 'Startup did not prune only the stale background tab');
    assert(document.querySelectorAll('#note-editor > .cm-editor').length === 1 && tab('pinned').querySelector('[aria-label="Pinned"]'), 'Startup did not restore one editor and preserve the pin');
    assert(!Object.hasOwn(layout(), 'panes') && !Object.hasOwn(layout(), 'activePane'), 'Legacy split state was persisted again');
    assert(!document.querySelector('[aria-label^="Split "], .pane-divider, .pane-drop-preview'), 'Split controls are still rendered');
    const transfer = new DataTransfer();
    const drag = (target, type, x = 0, y = 0) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: x, clientY: y }));
    const bounds = view().dom.getBoundingClientRect();
    drag(tab('other'), 'dragstart');
    drag(view().dom, 'dragover', bounds.right - 5, bounds.top + 120);
    drag(view().dom, 'drop', bounds.right - 5, bounds.top + 120);
    drag(tab('other'), 'dragend');
    assert(layout().active === 'first' && document.querySelectorAll('#note-editor > .cm-editor').length === 1, 'Dragging a tab onto the editor changed the layout');
    await quickOpen('quick');
    assert(layout().tabs.join() === 'quick,other,pinned', 'Quick Open accumulated another tab');
    await search('search');
    assert(layout().tabs.join() === 'search,other,pinned' && view().state.selection.main.head === 3, 'Search did not reuse the tab and jump to the match');
    await menu('search', 'Pin tab');
    await quickOpen('stale');
    assert(layout().tabs.join() === 'search,other,pinned,stale', 'Opening a note replaced a pin, or the stale note could not be reopened');
    await quickOpen('dirty', true);
    await quickOpen('other', true);
    assert(layout().tabs.join() === 'search,other,pinned,stale,dirty', 'Modifier Quick Open did not preserve the origin or deduplicate the destination');
    tab('dirty').click();
    await show('dirty');
    view().dispatch({ changes: { from: 0, insert: 'Unsaved ' }, selection: { anchor: 3 } });
    tab('other').click();
    await show('other');
    await wait(() => rejectSave, 'No save in flight');
    clock += tabIdleMs;
    window.dispatchEvent(new Event('focus'));
    assert(layout().tabs.join() === 'search,other,pinned,dirty', 'Idle cleanup did not protect the pin, visible tab, or in-flight save');
    rejectSave(new Error('Synthetic save failure'));
    await new Promise(resolve => setTimeout(resolve, 50));
    window.dispatchEvent(new Event('focus'));
    assert(layout().tabs.includes('dirty'), 'Idle cleanup removed the tab after a failed save');
    tab('dirty').click();
    await wait(() => view()?.state.sliceDoc() === 'Unsaved Text of dirty' && document.querySelector('.status-banner.error')?.textContent.includes('Synthetic save failure'), 'The failed draft and save error were not retained');
    assert(view().state.selection.main.head === 3, 'Switching tabs lost the draft cursor');
    await menu('search', 'Unpin tab');
    assert(layout().tabActivity.search.pinned === false, 'Unpin was not saved');
    dock('[aria-label="New tab"]').click();
    await wait(() => layout().tabs.includes(''), 'Explicit New Tab did not open a launcher');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', code: 'KeyN', [accel]: true, bubbles: true, cancelable: true }));
    await show('new');
    assert(!layout().tabs.includes('') && layout().tabs.at(-1) === 'new', 'New Note left an unused launcher tab behind');
    return { startup: true, singleEditor: true, pins: true, quickOpen: true, search: true, deduplicate: true, reopen: true, inFlight: true, failedDraft: true, launcher: true };
  } finally {
    await unmount(app);
    Date.now = originalNow;
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
