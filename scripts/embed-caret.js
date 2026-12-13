// With Vite running: swift scripts/webkit-smoke.swift scripts/embed-caret.js
async (page) => page.evaluate(async () => {
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  await import('/src/styles.css');
  const parent = document.createElement('div');
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed; top:0; left:0; height:420px; width:720px';
  document.body.append(parent);
  const source = 'Before text\n![[Map.canvas]]\nBetween embeds\n![[Note]]\nAfter text';
  const wait = async (test, reason) => {
    for (let i = 0; i < 80; i++) {
      if (test()) return;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(reason);
  };
  try {
    for (const vim of [false, true]) {
      const view = new EditorView({ parent, state: newEditorState(source, { anchor: 4, head: 4 }, true, vim, {
        onUpdate() {}, follow() {}, wiki: { resolve: () => 'note', source: 'host' },
        embeds: { read: async () => 'Embedded note content', follow() {} },
        loadImage: async () => new TextEncoder().encode('{"nodes":[],"edges":[]}').buffer,
      }) });
      try {
        view.focus();
        const press = (key, shiftKey = false) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }));
        const onLine = line => view.state.doc.lineAt(view.state.selection.main.head).number === line;
        const raw = line => [...view.contentDOM.children].some(el => el.classList.contains('cm-line') && el.textContent === view.state.doc.line(line).text);
        const previewed = line => view.contentDOM.querySelector(line === 2 ? '.wb-attachment' : '.wb-note-embed');
        await wait(() => previewed(2) && previewed(4)?.textContent.includes('Embedded note content'), 'Attachment and note did not render');
        const down = vim ? 'j' : 'ArrowDown', up = vim ? 'k' : 'ArrowUp';
        for (const [key, line] of [[down, 2], [down, 3], [down, 4], [down, 5], [up, 4], [up, 3], [up, 2], [up, 1]]) {
          press(key);
          await wait(() => onLine(line), `${vim ? 'Vim' : 'Normal'} ${key} skipped line ${line}`);
          if (line % 2 === 0 && (!raw(line) || previewed(line))) throw new Error(`Caret on line ${line} did not reveal its Markdown`);
          if (line % 2 === 1 && (!previewed(2) || !previewed(4))) throw new Error('Moving away did not bring previews back');
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
        if (!vim) {
          press('ArrowDown', true);
          await wait(() => onLine(2) && !view.state.selection.main.empty && raw(2), 'Keyboard selection did not include and reveal the attachment line');
        }
        if (view.state.sliceDoc() !== source) throw new Error('Navigation altered the note');
      } finally { view.destroy(); }
    }
    return { arrows: true, vim: true, rangeSelection: true, restoredPreviews: true };
  } finally { parent.remove(); }
})
