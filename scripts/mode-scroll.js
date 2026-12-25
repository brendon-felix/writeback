// With Vite running, run against /scripts/webkit-fixture.html (mock IPC).
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const root = '/Synthetic test/Mode scroll';
  const key = `writeback.layout.1.vault:${root}`;
  localStorage.setItem(key, JSON.stringify({ active: 'vault-long', tabs: ['vault-long'], modal: false, live: false }));
  const text = ['---', 'title: Long', 'tags: [a, b]', '---', ...Array.from({ length: 80 }, (_, i) =>
    `# Large heading ${i}\n\nMARK${i} body with **bold** and [a link](https://example.com/a/very/long/address/that/live/preview/hides) ${'and more wrapped words '.repeat(12)}\n\n${i % 5 ? '' : `| A | B |\n| - | - |\n${`| ${i} | cell |\n`.repeat(9)}`}`)].join('\n');
  const summary = { id: 'vault-long', title: 'Long', path: 'Long.md', group: 'Workspace', modifiedMs: 0 };
  mockWindows('main');
  mockIPC((command) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Mode scroll' };
    if (command === 'vault_catalog') return { notes: [summary], folders: [] };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return { summary, text, revision: '1' };
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const app = mount(Workspace, { target: document.getElementById('app') });
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const results = {};
  try {
    let view;
    for (let i = 0; i < 100 && !(view = EditorView.findFromDOM(document.querySelector('.cm-editor') ?? document.body)); i++) await wait(20);
    assert(view, 'Note did not open');
    await wait(200);
    const scroller = view.scrollDOM;
    const toggle = () => document.querySelector('.display-toggle').click();
    const y = pos => { const r = view.coordsAtPos(pos, 1); return r ? (r.top + r.bottom) / 2 - scroller.getBoundingClientRect().top : NaN; };
    const middle = () => view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + 90, y: scroller.getBoundingClientRect().top + scroller.clientHeight / 2 }, false);
    const lineOf = pos => view.state.doc.lineAt(pos).number;

    // Caret visible: its row must not move, before paint or after settling.
    for (const mark of ['MARK12 ', 'MARK41 ', 'MARK66 ']) {
      const pos = text.indexOf(mark) + 3;
      view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: 'center' }) });
      await wait(150);
      const start = y(pos), scroll = scroller.scrollTop;
      toggle();
      const now = y(pos);
      await wait(550);
      const live = y(pos), liveScroll = scroller.scrollTop;
      toggle();
      await wait(550);
      results[mark.trim()] = [start, now, live, y(pos), scroll, liveScroll, scroller.scrollTop].map(Math.round);
      assert(Math.abs(now - start) < 3 && Math.abs(live - start) < 3, `Caret row moved: ${results[mark.trim()]}`);
      assert(Math.abs(y(pos) - start) < 3, `Round trip moved: ${results[mark.trim()]}`);
    }

    // Caret off screen: the text in the middle of the view stays there.
    view.dispatch({ selection: { anchor: 0 } });
    for (const part of [.3, .6, .85]) {
      scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * part;
      await wait(200);
      const pos = middle(), before = lineOf(pos), start = y(pos);
      toggle();
      await wait(550);
      const after = lineOf(middle());
      toggle();
      await wait(550);
      results[`middle ${part}`] = [before, after, Math.round(start), Math.round(y(pos))];
      assert(Math.abs(after - before) <= 2, `Middle line changed: ${before} → ${after}`);
      assert(Math.abs(y(pos) - start) < 3, `Middle round trip moved: ${start} → ${y(pos)}`);
    }

    // The top stays at the top, and scrolling right after a switch wins.
    view.dispatch({ selection: { anchor: text.length } });
    scroller.scrollTop = 0;
    await wait(200);
    toggle(); await wait(550);
    assert(scroller.scrollTop < 2, `Left the top: ${scroller.scrollTop}`);
    toggle();
    scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: 1, bubbles: true, cancelable: true }));
    scroller.scrollTop = 900;
    // CodeMirror may correct scrollTop as it measures rows above; the text must stay put.
    const pos = middle(), chosen = y(pos);
    await wait(550);
    results.userScroll = [chosen, y(pos), scroller.scrollTop].map(Math.round);
    assert(scroller.scrollTop > 500 && Math.abs(y(pos) - chosen) < 3, `Fought the user's scrolling: ${results.userScroll}`);
  } finally { await unmount(app); localStorage.removeItem(key); }
  return results;
})
