// With `npm run dev` running, open its URL in Playwright CLI, then run:
// npx -y @playwright/cli run-code --filename scripts/caret-resize.js
// Mount the actual editor and stylesheet, without needing Tauri IPC.
async (page) => {
  const results = await page.evaluate(async () => {
    await import('/src/styles.css');
    const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
    const { newEditorState } = await import('/src/editor.ts');
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const results = [];
    for (const modal of [true, false]) {
      const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
      host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:1000px';
      document.body.append(host);
      const text = 'Take the measurements before drilling. '.repeat(5);
      const head = 105;
      const state = newEditorState(text, { anchor: head, head }, true, modal, { onUpdate() {}, follow() {} });
      const view = new EditorView({ state, parent: host });
      try {
        view.focus();
        await frame(); await frame();
        const widths = Array.from({ length: 25 }, (_, i) => 980 - i * 20);
        let maxX = 0, maxY = 0;
        for (const width of [...widths, ...widths.slice(0, -1).reverse(), 1000]) {
          await frame();
          // Sample after reflow and the resize observers, without waiting for
          // the editor's debounced fallback or calling its layout methods.
          const resized = new Promise(resolve => {
            const observer = new ResizeObserver(() => { observer.disconnect(); resolve(); });
            observer.observe(view.scrollDOM);
          });
          host.style.width = `${width}px`;
          await resized;
          const cursor = host.querySelector(modal ? '.cm-fat-cursor' : '.cm-cursor-primary');
          if (!cursor || view.state.selection.main.head !== head) throw new Error(`Caret lost at ${width}px`);
          const { node, offset } = view.domAtPos(head);
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + 1);
          const expected = range.getBoundingClientRect();
          const actual = cursor.getBoundingClientRect();
          maxX = Math.max(maxX, Math.abs(actual.left - expected.left));
          maxY = Math.max(maxY, Math.abs(actual.top - expected.top));
        }
        results.push({ mode: modal ? 'Vim' : 'regular', maxX, maxY });
      } finally {
        view.destroy();
        host.remove();
      }
    }
    return results;
  });
  if (results.some(({ maxX, maxY }) => maxX > 2 || maxY > 2)) {
    throw new Error(`Caret detached from the selected character: ${JSON.stringify(results)}`);
  }
  return results;
}
