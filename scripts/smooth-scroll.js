// With Vite running, verify real editor scrolling in Playwright or WKWebView.
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { newEditorState } = await import('/src/editor.ts');
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:380px;width:700px';
  document.body.append(host);
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const text = Array.from({ length: 150 }, (_, i) => `Line ${i + 1} of the note`).join('\n');
  const results = {};
  try {
    for (const vim of [false, true]) {
      const view = new EditorView({ parent: host, state: newEditorState(text, { anchor: 0, head: 0 }, false, vim, { onUpdate() {}, follow() {} }) });
      try {
        view.focus();
        await frame(); await frame();
        const scroller = view.scrollDOM;
        const key = (key, extra) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...extra }));
        const wheel = (deltaMode, deltaY) => scroller.dispatchEvent(new WheelEvent('wheel', { deltaMode, deltaY, bubbles: true, cancelable: true }));
        if (!vim) {
          assert(wheel(0, 30), 'Pixel scrolling must stay native');
          assert(!wheel(1, 3) && !wheel(1, 2), 'Line wheel should be handled');
          assert(scroller.scrollTop === 0, 'Line wheel jumped instantly');
          await wait(55);
          const mid = scroller.scrollTop;
          await wait(240);
          assert(mid > 0 && scroller.scrollTop > mid, `No incremental wheel motion: ${mid} → ${scroller.scrollTop}`);
          assert(Math.abs(scroller.scrollTop - 5 * view.defaultLineHeight) < 2, 'Repeated line deltas did not accumulate');
          scroller.scrollTop = 0;
          await frame();
        }
        // Place the caret just above the lower scroll margin; the next line
        // motion must move the caret immediately and ease the viewport after it.
        const bottom = scroller.getBoundingClientRect().bottom - 55;
        let line = 2;
        while (view.coordsAtPos(view.state.doc.line(line + 1).from).bottom < bottom) line++;
        view.dispatch({ selection: { anchor: view.state.doc.line(line).from } });
        await frame();
        const start = scroller.scrollTop;
        key(vim ? 'j' : 'ArrowDown');
        assert(view.state.doc.lineAt(view.state.selection.main.head).number === line + 1, 'Keyboard motion did not move the caret');
        assert(scroller.scrollTop === start, 'Keyboard motion jumped immediately');
        await wait(55);
        const mid = scroller.scrollTop;
        await wait(220);
        const end = scroller.scrollTop;
        assert(mid > start && end > mid, `No incremental ${vim ? 'Vim' : 'arrow key'} motion: ${start} → ${mid} → ${end}`);
        results[vim ? 'vimMotion' : 'arrowMotion'] = [start, mid, end];
        if (!vim) {
          key('PageDown');
          await wait(60);
          const pageMid = scroller.scrollTop;
          await wait(240);
          assert(pageMid > end && scroller.scrollTop > pageMid, 'PageDown did not animate');
          const target = view.state.doc.line(100).from;
          view.dispatch({ selection: { anchor: target }, effects: EditorView.scrollIntoView(target, { y: 'start' }) });
          await frame(); await frame();
          const bounds = scroller.getBoundingClientRect();
          assert(view.coordsAtPos(target).top - bounds.top < 92, 'Programmatic reveal should still land immediately');
        } else {
          key('d', { ctrlKey: true });
          assert(scroller.scrollTop === end, 'Vim half-page jumped immediately');
          await wait(65);
          const half = scroller.scrollTop;
          await wait(230);
          assert(half > end && scroller.scrollTop > half, 'Vim half-page did not animate');
          results.halfPage = [end, half, scroller.scrollTop];
          const beforeJump = scroller.scrollTop;
          key('G', { shiftKey: true });
          assert(view.state.doc.lineAt(view.state.selection.main.head).number === 150, 'Vim G did not reach the last line');
          await wait(65);
          const jumpMid = scroller.scrollTop;
          await wait(260);
          const jumpEnd = scroller.scrollTop;
          const tail = view.coordsAtPos(view.state.selection.main.head);
          assert(jumpMid > beforeJump && jumpEnd > jumpMid && tail && tail.bottom < scroller.getBoundingClientRect().bottom, 'Vim G did not smoothly reveal the last line');
          results.vimJump = [beforeJump, jumpMid, jumpEnd];
        }
      } finally { view.destroy(); }
    }
    const matchMedia = window.matchMedia;
    window.matchMedia = query => query.includes('prefers-reduced-motion') ? { matches: true } : matchMedia.call(window, query);
    try {
      const state = newEditorState(text, { anchor: 0, head: 0 }, false, false, { onUpdate() {}, follow() {} });
      const view = new EditorView({ parent: host, state });
      try {
        await frame(); await frame();
        view.scrollDOM.dispatchEvent(new WheelEvent('wheel', { deltaMode: 1, deltaY: 3, bubbles: true, cancelable: true }));
        assert(view.scrollDOM.scrollTop > 0, 'Reduced-motion wheel scroll must be immediate');
      } finally { view.destroy(); }
    } finally { window.matchMedia = matchMedia; }
  } finally { host.remove(); }
  return results;
})
