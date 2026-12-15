// With Vite running: swift scripts/webkit-smoke.swift scripts/heading-shortcuts.js
async (page) => page.evaluate(async () => {
  const { EditorView, undo, getCM } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  await import('/src/styles.css');
  const source = 'One\n## Two\nThree\nLeave this alone';
  const parent = document.createElement('div');
  document.body.append(parent);
  const mac = /Mac/.test(navigator.platform);
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  for (const [live, modal] of [[false, false], [true, false], [true, true]]) {
    const view = new EditorView({ parent, state: newEditorState(source, { anchor: 1, head: 1 }, live, modal, { onUpdate() {}, follow() {} }) });
    const key = (key, options = {}) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
      key, bubbles: true, cancelable: true, ...options,
    }));
    const shortcut = digit => key(String(digit), { code: `Digit${digit}`, metaKey: mac, ctrlKey: !mac });
    try {
      view.focus();
      if (modal) {
        key('V', { shiftKey: true });
        key('j');
        key('j');
        assert(getCM(view)?.state.vim?.visualLine, 'Could not start a Vim linewise selection');
      } else {
        view.dispatch({ selection: { anchor: 1, head: source.indexOf('Three') } });
      }
      assert(!shortcut(4), 'Heading shortcut was not handled');
      assert(view.state.sliceDoc() === '#### One\n#### Two\n#### Three\nLeave this alone', 'Heading shortcut did not set all selected lines to H4');
      assert(!shortcut(0), 'Clear heading shortcut was not handled');
      assert(view.state.sliceDoc() === 'One\nTwo\nThree\nLeave this alone', 'Clear heading did not remove only the selected heading prefixes');
      assert(undo(view) && view.state.sliceDoc() === '#### One\n#### Two\n#### Three\nLeave this alone', 'Clearing the headings did not undo in one step');
    } finally { view.destroy(); }
  }
  parent.remove();
  return { modifier: mac ? 'Command' : 'Control', source: true, livePreview: true, vimVisual: true, undo: true };
})
