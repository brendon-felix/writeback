// With the dev server running, open its URL in Playwright CLI, then run:
// npx -y @playwright/cli run-code --filename scripts/selection-geometry.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { Vim, getCM } = await import('/node_modules/.vite/deps/@replit_codemirror-vim.js');
  const { newEditorState } = await import('/src/editor.ts');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function measure() { await frame(); await frame(); }
  function expect(condition, message) { if (!condition) throw new Error(message); }
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:700px';
  document.body.append(host);
  const text = 'One\nA much wider second line\n\nLast';
  const makeState = (doc, modal) => newEditorState(doc, { anchor: 0, head: 0 }, true, modal, { onUpdate() {}, follow() {} });
  const view = new EditorView({ state: makeState(text, true), parent: host });
  const markers = () => [...host.querySelectorAll('.wb-selection')];
  const rects = () => markers().map(marker => marker.getBoundingClientRect());
  try {
    view.focus();
    const cm = getCM(view);
    for (const key of ['V', 'j', 'j', 'j']) Vim.handleKey(cm, key, 'user');
    await measure();
    const selected = rects();
    expect(selected.length === 4, `Expected one highlight per line including the blank, got ${selected.length}`);
    expect(selected.every(row => Math.abs(row.left - selected[0].left) <= 1), 'Full lines should share a left edge');
    expect(selected[1].width > selected[0].width * 3 && selected[2].width < selected[0].width,
      'Each full line should hug its text, not fill the editor width');
    expect(getComputedStyle(markers()[0]).borderRadius === '4px', 'Expected rounded highlight corners');
    expect(getComputedStyle(host.querySelector('.cm-selectionBackground')).visibility === 'hidden', 'Stock gutter fill is still visible');
    expect(view.state.sliceDoc() === text, 'Highlighting must not change the document');

    Vim.handleKey(cm, '<Esc>', 'user');
    await measure();
    expect(!markers().length, 'Leaving visual mode must clear the highlight');
    view.setState(makeState(text, false));
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from + 2, head: 1 } });
    await measure();
    const partial = rects();
    expect(partial.length === 4 && partial[0].left > selected[0].left + 3 && partial[3].width < selected[3].width,
      'Character selections should retain their partial start and end');

    view.setState(makeState('Keep **bold** and `code` together', false));
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    await measure();
    expect(rects().length === 1, 'Adjacent Markdown syntax spans should share one highlight');

    host.style.width = '280px';
    const wrapped = 'Wide text that will wrap over several rows at this width. ' + 'Some more words to wrap.';
    view.setState(makeState(wrapped, false));
    view.dispatch({ selection: { anchor: 0, head: wrapped.length } });
    await measure();
    const rows = rects();
    expect(rows.length > 2 && new Set(rows.map(row => Math.round(row.top))).size === rows.length,
      'Soft-wrapped text should produce a separate highlight per visual row');
    expect(rows.every(row => row.width < 250), 'Wrapped highlights should not extend into the gutter');
    return { visualLineWidths: selected.map(row => Math.round(row.width)), wrappedRows: rows.length };
  } finally {
    view.destroy();
    host.remove();
  }
})
