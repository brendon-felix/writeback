// With Vite running: swift scripts/webkit-smoke.swift scripts/auto-pair.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView, getCM } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  const parent = document.body.appendChild(document.createElement('div'));
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:540px;width:810px';
  const hooks = { onUpdate() {}, follow() {} };
  const view = new EditorView({ parent, state: newEditorState('', { anchor: 0, head: 0 }, true, false, hooks) });
  const key = (key) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', {
    key, shiftKey: /^[A-Z(){}]$/.test(key), bubbles: true, cancelable: true,
  }));
  const waitFor = async (test, message) => {
    for (let i = 0; i < 80; i++) { if (test()) return; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message());
  };
  const text = () => view.state.sliceDoc();
  const type = async (char, expected, head) => {
    document.execCommand('insertText', false, char);
    await waitFor(() => text() === expected && view.state.selection.main.head === head,
      () => `Typing ${char}: expected ${JSON.stringify(expected)} at ${head}, got ${JSON.stringify(text())} at ${view.state.selection.main.head}`);
  };
  try {
    view.focus();
    await type('[', '[]', 1);
    await type('[', '[[]]', 2);
    await type('A', '[[A]]', 3);
    await type(']', '[[A]]', 4);
    await type(']', '[[A]]', 5);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '' }, selection: { anchor: 0 } });
    await type('`', '``', 1);
    await type('`', '``', 2);
    await type('`', '```\n```', 3);
    // The copy control floats at the right edge, but the caret must stay at
    // the end of the actual fence text even as the widget is added.
    const fence = view.contentDOM.querySelector('.wb-code-first .wb-code-fence');
    const copy = view.contentDOM.querySelector('.wb-code-first .wb-code-copy button');
    const caret = view.dom.querySelector('.cm-cursor-primary');
    const x = element => element?.getBoundingClientRect().left;
    const fenceEnd = () => fence?.getBoundingClientRect().right;
    await waitFor(() => Math.abs(x(caret) - fenceEnd()) < 2 && x(copy) - x(caret) > 20,
      () => `Opening fence caret misplaced (caret ${x(caret)}, fence ${fenceEnd()}, copy ${x(copy)})`);
    key('Enter');
    await type('x', '```\nx\n```', 5);
    view.dispatch({ selection: { anchor: 3 } });
    key('Backspace');
    if (text() !== 'x') throw new Error(`Fence deletion left ${JSON.stringify(text())}`);

    view.setState(newEditorState('line\nword', { anchor: 0, head: 0 }, false, true, hooks));
    view.focus();
    for (const k of 'yss{') key(k);
    if (text() !== '{ line }\nword') throw new Error(`yss{ produced ${JSON.stringify(text())}`);
    if (view.state.selection.main.head !== text().indexOf('}')) throw new Error('yss{ did not leave the caret on its closing brace');
    for (const k of 'j0veS)') key(k);
    if (text() !== '{ line }\n(word)') throw new Error(`Visual S) produced ${JSON.stringify(text())}`);
    if (view.state.selection.main.head !== text().indexOf(')')) throw new Error('Visual surround did not leave the caret at the end');
    key('A');
    if (!getCM(view).state.vim.insertMode) throw new Error('Vim did not enter Insert mode');
    let at = view.state.selection.main.head;
    await type(' ', '{ line }\n(word) ', ++at);
    await type('$', '{ line }\n(word) $$', at + 1);
    await type('$', '{ line }\n(word) $$$$', at + 2);
    await type('x', '{ line }\n(word) $$x$$', at + 3);
    await type('$', '{ line }\n(word) $$x$$', at + 4);
    await type('$', '{ line }\n(word) $$x$$', at + 5);
    return { wikiClosers: true, fence: true, fenceCaret: true, fenceDeletion: true, vim: true, insertMode: true };
  } finally { view.destroy(); parent.remove(); }
})
