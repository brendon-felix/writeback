// With Vite running, run against /scripts/webkit-fixture.html or with webkit-smoke.swift.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, undo, unmount } = await import('/scripts/editor-smoke.ts');
  const root = '/Synthetic test/History';
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'vault-alpha', tabs: ['vault-alpha'], modal: false, live: true }));
  const summaries = ['Alpha', 'Beta', 'Gamma'].map(title => ({ id: `vault-${title.toLowerCase()}`, title, path: `${title}.md`, group: 'Workspace', modifiedMs: 0 }));
  const notes = new Map(summaries.map(summary => [summary.id, { summary, text: `# ${summary.title}\n\nBody text${summary.title === 'Alpha' ? '\n\n[[Alpha#Section]]\n\n## Section\n\nSection text' : ''}`, revision: '1' }]));
  let rejectSave = false;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'History' };
    if (command === 'vault_catalog') return { notes: summaries, folders: [] };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return notes.get(args.id);
    if (command === 'save_note') {
      if (rejectSave) throw new Error('Synthetic save failure');
      const note = { ...notes.get(args.id), text: args.text, revision: '2' };
      notes.set(args.id, note);
      return note;
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const app = mount(Workspace, { target: document.getElementById('app') });
  const assert = (condition, reason) => { if (!condition) throw new Error(reason); };
  const wait = async (test, reason) => {
    for (let i = 0; i < 120; i++) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  const button = name => document.querySelector(`.history-pill button[aria-label="${name}"]`);
  const view = () => EditorView.findFromDOM(document.querySelector('.cm-editor') ?? document.body);
  const show = title => wait(() => view()?.state.sliceDoc().startsWith(`# ${title}`) && view(), `${title} did not open`);
  const open = async title => {
    document.querySelector(`.rail-dock [data-tree-path="${title}.md"]`).click();
    await show(title);
  };
  try {
    await show('Alpha');
    assert(button('Back').disabled && button('Forward').disabled, 'History was not initially empty');
    const pill = document.querySelector('.history-pill');
    const buttons = [...pill.querySelectorAll('button')];
    const style = getComputedStyle(pill);
    const box = pill.getBoundingClientRect();
    const root = document.documentElement;
    const mac = root.classList.contains('mac');
    const blur = style.backdropFilter || style.webkitBackdropFilter || 'none';
    assert(buttons.every(b => b.offsetHeight === 30 && b.offsetWidth === 30 && getComputedStyle(b).borderRadius === (mac ? '6px' : '50%') && b.querySelector('svg').getBoundingClientRect().width === 15 && b.querySelector('svg').getAttribute('stroke-width') === '1.75'), 'Wrong history button size, shape or glyph');
    if (mac) {
      assert(style.padding === '2px' && style.gap === '1px' && style.borderRadius === '9px' && box.width === 67 && box.height === 36, 'Wrong macOS history group geometry');
      assert(blur === 'none' && style.boxShadow === 'none', 'macOS history group should share the titlebar material');
    } else {
      const probe = document.createElement('span');
      // Engines can round a half-pixel hairline to the current pixel grid.
      probe.style.border = '.5px solid rgba(255, 255, 255, .14)';
      document.body.append(probe);
      const reference = getComputedStyle(probe);
      const border = parseFloat(reference.borderTopWidth);
      assert(style.padding === '2px' && style.gap === '2px' && style.borderRadius === '999px' && box.width === 66 + 2 * border && box.height === 34 + 2 * border, `History pill is ${box.width}×${box.height}, expected ${66 + 2 * border}×${34 + 2 * border} (Subthread Tauri)`);
      assert(style.borderTopWidth === reference.borderTopWidth && style.borderTopColor === reference.borderTopColor, 'History pill border differs from Subthread Tauri');
      const supportsBlur = CSS.supports('backdrop-filter', 'blur(20px)') || CSS.supports('-webkit-backdrop-filter', 'blur(20px)');
      const windows = root.classList.contains('windows');
      const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches;
      const usesBlur = supportsBlur && !windows && !reduced;
      probe.style.background = usesBlur ? 'rgba(34, 33, 37, .5)' : windows && !reduced ? 'rgba(30, 29, 33, .96)' : '#1e1d21';
      probe.style.color = '#dedcda';
      probe.style.boxShadow = '0 8px 24px rgba(0, 0, 0, .22), 0 1px 2px rgba(0, 0, 0, .16)';
      assert(['backgroundColor', 'color', 'boxShadow'].every(key => style[key] === reference[key]), 'History pill colors or shadow differ from Subthread Tauri');
      probe.remove();
      assert((usesBlur ? /^blur\(20px\) saturate\((1\.6|160%)\)$/ : /^none$/).test(blur), 'Wrong history pill blur');
    }
    await open('Beta');
    assert(!button('Back').disabled && button('Forward').disabled, 'Cannot go back after opening Beta');
    button('Back').click();
    const alpha = await show('Alpha');
    assert(button('Back').disabled && !button('Forward').disabled, 'Forward history was not retained');
    alpha.dispatch({ changes: { from: alpha.state.doc.length, insert: ' edited' } });
    rejectSave = true;
    button('Forward').click();
    await wait(() => document.querySelector('[role=alert]')?.textContent.includes('Synthetic save failure'), 'Save failure did not block navigation');
    assert(view() === alpha && view().state.sliceDoc().endsWith(' edited') && !button('Forward').disabled, 'Failed save lost the draft or moved history');
    rejectSave = false;
    button('Forward').click();
    await show('Beta');
    button('Back').click();
    const reopened = await show('Alpha');
    assert(reopened.state.sliceDoc().endsWith(' edited') && undo(reopened), 'Back lost the saved edit or its undo history');
    await open('Gamma');
    assert(button('Forward').disabled, 'New navigation did not clear the forward branch');
    button('Back').click();
    await show('Alpha');
    assert(!button('Forward').disabled && button('Back').disabled, 'Branch did not retain the correct history');
    const sameNote = view();
    const origin = sameNote.state.doc.line(3).from + 2;
    sameNote.dispatch({ selection: { anchor: origin } });
    const jump = await wait(() => sameNote.dom.querySelector('[data-heading="Section"]'), 'Heading link not visible');
    jump.click();
    await wait(() => sameNote.state.doc.lineAt(sameNote.state.selection.main.head).text === '## Section' && sameNote.dom.hasAttribute('data-wb-caret-parked'),
      'Heading link did not jump and park the caret');
    assert(button('Forward').disabled, 'Heading visit did not clear the forward branch');
    button('Back').click();
    await wait(() => sameNote.state.selection.main.head === origin, 'Back did not restore the position before the heading jump');
    button('Forward').click();
    await wait(() => sameNote.state.doc.lineAt(sameNote.state.selection.main.head).text === '## Section' && sameNote.dom.hasAttribute('data-wb-caret-parked'),
      'Forward did not restore the heading jump with the caret parked');
    const rail = document.querySelector('.rail-dock');
    const currentTab = () => rail.querySelector('.tab-main[aria-current=page]')?.closest('[data-tab-key]').dataset.tabKey;
    const tab = key => rail.querySelector(`[data-tab-key="${key}"] .tab-main`);
    const first = currentTab();
    const meta = /Mac/.test(navigator.platform) ? { metaKey: true } : { ctrlKey: true };
    rail.querySelector('[data-tree-path="Beta.md"]').dispatchEvent(new MouseEvent('click', { bubbles: true, ...meta }));
    await show('Beta');
    const second = currentTab();
    assert(second !== first && button('Back').disabled && button('Forward').disabled, 'New tab inherited another tab’s history');
    await open('Gamma');
    assert(currentTab() === second && !button('Back').disabled, 'Navigation did not stay in the second tab');
    button('Back').click();
    await show('Beta');
    tab(first).click();
    await show('Alpha');
    assert(!button('Back').disabled && button('Forward').disabled, 'Switching tabs changed the original history');
    assert(view().state.doc.lineAt(view().state.selection.main.head).text === '## Section', 'Switching tabs lost the original heading');
    tab(second).click();
    await show('Beta');
    assert(button('Back').disabled && !button('Forward').disabled, 'Switching away cleared the second tab’s forward branch');
    button('Forward').click();
    await show('Gamma');
    assert(currentTab() === second, 'History replay switched tabs');
    return { pill: `${box.width}×${box.height}`, arrows: true, backForward: true, saveFailure: true, undo: true, branch: true, heading: true, perTab: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
