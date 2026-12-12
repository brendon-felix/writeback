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
    assert(buttons.every(b => b.offsetHeight === 32 && b.offsetWidth === 32 && getComputedStyle(b).borderRadius === '50%' && b.querySelector('svg').getBoundingClientRect().width === 15), 'History buttons do not match Subthread’s circles and glyphs');
    const style = getComputedStyle(pill);
    assert(pill.offsetWidth === 76 && pill.offsetHeight === 40 && style.gap === '4px' && style.padding === '3px' && style.borderRadius === '20px', 'History pill geometry differs from Subthread');
    const probe = document.createElement('span');
    probe.style.color = '#ffffff26';
    pill.append(probe);
    assert(style.borderTopWidth === '1px' && style.borderTopColor === getComputedStyle(probe).color, 'History pill border differs from Subthread');
    probe.remove();
    const root = document.documentElement;
    const supportsBlur = CSS.supports('backdrop-filter', 'blur(8px)') || CSS.supports('-webkit-backdrop-filter', 'blur(8px)');
    const usesBlur = supportsBlur && !root.classList.contains('windows') && !matchMedia('(prefers-reduced-transparency: reduce)').matches;
    assert((style.backdropFilter || style.webkitBackdropFilter || 'none') === (usesBlur ? 'blur(8px)' : 'none'), 'Wrong history pill blur');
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
    await wait(() => sameNote.state.doc.lineAt(sameNote.state.selection.main.head).text === '## Section', 'Heading did not open');
    assert(button('Forward').disabled, 'Heading visit did not clear the forward branch');
    button('Back').click();
    await wait(() => sameNote.state.selection.main.head === origin, 'Back did not restore the position before the heading jump');
    button('Forward').click();
    await wait(() => sameNote.state.doc.lineAt(sameNote.state.selection.main.head).text === '## Section', 'Forward did not restore the heading jump');
    return { arrows: true, backForward: true, saveFailure: true, undo: true, branch: true, heading: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
