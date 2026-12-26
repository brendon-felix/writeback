// With Vite running: swift scripts/webkit-smoke.swift scripts/highlight-colors.js
async (page) => page.evaluate(async () => {
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  await import('/src/styles.css');
  const wait = async (test, message) => {
    for (let i = 0; i < 100; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const labels = ['Default', 'Red', 'Orange', 'Yellow', 'Green', 'Blue', 'Purple'];
  for (const live of [false, true]) {
    const host = document.createElement('div');
    host.className = 'editor-host';
    document.body.append(host);
    const view = new EditorView({ parent: host, state: newEditorState('', { anchor: 0, head: 0 }, live, false, { onUpdate() {}, follow() {} }) });
    const rows = () => [...view.dom.querySelectorAll('.wb-caret-completions li')];
    const press = key => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const type = async (text, expected) => {
      document.execCommand('insertText', false, text);
      await wait(() => view.state.sliceDoc() === expected, `Unexpected source after typing ${text}: ${view.state.sliceDoc()}`);
    };
    try {
      view.focus();
      await type('=', '=');
      await type('=', '====');
      await wait(() => rows().length === 7, 'The color picker did not open after ==');
      assert(rows().map(row => row.querySelector('.cm-completionLabel')?.textContent).join(',') === labels.join(','), 'The picker did not offer the Obsidian palette');
      const swatch = i => getComputedStyle(rows()[i].querySelector('.cm-completionIcon'), '::after').backgroundColor;
      assert(swatch(1) !== swatch(6) && swatch(1) !== 'rgba(0, 0, 0, 0)', 'Picker colors did not render as swatches');
      if (live) rows()[6].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      else { press('ArrowDown'); press('ArrowDown'); press('Tab'); }
      const emoji = live ? '🟣' : '🟠';
      await wait(() => view.state.sliceDoc() === `==${emoji}==` && !rows().length, 'Choosing a color did not insert just the emoji');
      assert(view.state.selection.main.head === 4 && view.hasFocus, 'Choosing a color did not leave the caret between the delimiters');
      await type('test', `==${emoji}test==`);
      await type('=', `==${emoji}test==`);
      await type('=', `==${emoji}test==`);
      const colored = `==${emoji}test== `;
      await type(' ', colored);
      if (live) assert(view.dom.querySelector('.wb-highlight-purple')?.textContent === 'test', 'Live Preview did not render the chosen color without its emoji');
      await type('=', colored + '=');
      await type('=', colored + '====');
      await wait(() => rows().length === 7, 'The picker did not reopen for a second highlight');
      press('Escape');
      await wait(() => !rows().length, 'Escape did not dismiss the color picker');
      await type('plain', colored + '==plain==');
      // Wrapping a selection offers the same colors, and keeps it selected.
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'alpha beta gamma' }, selection: { anchor: 6, head: 10 } });
      await type('=', 'alpha ==beta== gamma');
      await wait(() => rows().length === 7, 'The picker did not open for a wrapped selection');
      await type('=', 'alpha ==beta== gamma');
      await wait(() => rows().length === 7, 'A second equals sign closed the picker');
      assert(view.contentDOM.textContent === 'alpha ==beta== gamma', 'The ignored equals sign was left on screen');
      rows()[4].dispatchEvent(new MouseEvent('mousedown', { button: 0, bubbles: true, cancelable: true }));
      await wait(() => view.state.sliceDoc() === 'alpha ==🟢beta== gamma' && !rows().length, 'Choosing a color did not mark the selection');
      const { from, to } = view.state.selection.main;
      assert(view.state.sliceDoc(from, to) === 'beta' && view.hasFocus, 'The wrapped text did not stay selected');
    } finally { view.destroy(); host.remove(); }
  }
  return { palette: true, keyboard: true, mouse: true, source: true, livePreview: true, defaultAfterEscape: true, selection: true };
})
