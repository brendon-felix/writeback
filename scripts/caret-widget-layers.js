// With Vite running, verify caret stacking in a real browser (including WKWebView).
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { newEditorState } = await import('/src/editor.ts');
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:700px';
  document.body.append(host);
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const task = '- [x] Checked';
  for (const vim of [true, false]) {
    const anchor = task.indexOf('Checked');
    const state = newEditorState(task, { anchor, head: anchor }, true, vim, { onUpdate() {}, follow() {} });
    const view = new EditorView({ state, parent: host });
    try {
      view.focus();
      await frame(); await frame();
      const cursor = host.querySelector(vim ? '.cm-fat-cursor' : '.cm-cursor-primary');
      const checkbox = host.querySelector('.wb-checkbox');
      assert(cursor && checkbox, 'Expected a caret next to a rendered checkbox');
      const caret = cursor.getBoundingClientRect();
      const box = checkbox.getBoundingClientRect();
      const x = caret.left + caret.width / 2, y = caret.top + caret.height / 2;
      // Deliberately overlap a positioned widget with the caret, as a focus
      // or animation effect can extend outside an inline widget's box.
      checkbox.style.translate = `${x - (box.left + box.width / 2)}px ${y - (box.top + box.height / 2)}px`;
      checkbox.style.zIndex = '1';
      assert(checkbox.contains(document.elementFromPoint(x, y)), 'The caret must not steal widget clicks');
      cursor.style.pointerEvents = 'auto'; // Inspect stacking, not screenshot colors.
      assert(document.elementFromPoint(x, y) === cursor, `${vim ? 'Vim' : 'Regular'} caret paints below positioned widgets`);
    } finally { view.destroy(); }
  }
  host.remove();
  return { vimCaretAboveWidgets: true, regularCaretAboveWidgets: true };
})
