// With Vite running: swift scripts/webkit-smoke.swift scripts/multicursor.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView, getCM, undo, Vim } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  const parent = document.body.appendChild(document.createElement('div'));
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:540px;width:810px';
  const text = 'first row\nother row\nthird row\n\n[[Target|A note link]]';
  let followed = 0;
  const state = (live, modal) => newEditorState(text, { anchor: 0, head: 0 }, live, modal, { onUpdate() {}, follow() { followed++; } });
  const view = new EditorView({ parent, state: state(true, false) });
  const wait = async (check, message) => {
    for (let i = 0; i < 80; i++) { const result = check(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const at = (line, col) => view.state.doc.line(line).from + col;
  const point = (line, col) => {
    const coords = view.coordsAtPos(at(line, col));
    if (!coords) throw new Error(`Missing pointer coordinates at ${line}:${col}`);
    return { clientX: coords.left + .1, clientY: (coords.top + coords.bottom) / 2 };
  };
  const mouse = (target, type, spot, mods = {}, buttons = 0) => target.dispatchEvent(new MouseEvent(type, { ...spot, ...mods, buttons, detail: 1, bubbles: true, cancelable: true }));
  const click = (spot, mods = {}, element = document.elementFromPoint(spot.clientX, spot.clientY)) => {
    mouse(element, 'mousedown', spot, mods, 1);
    mouse(document, 'mouseup', spot, mods);
    mouse(element, 'click', spot, mods);
  };
  const drag = (from, to, mods, buttons) => {
    mouse(document.elementFromPoint(from.clientX, from.clientY), 'mousedown', from, mods, buttons);
    mouse(document, 'mousemove', to, mods, buttons);
    mouse(document, 'mouseup', to, mods);
  };
  const key = (key, mods = {}) => view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, ...mods, bubbles: true, cancelable: true }));
  const heads = () => view.state.selection.ranges.map(range => range.head);
  const spans = () => view.state.selection.ranges.map(({ from, to }) => view.state.sliceDoc(from, to));
  try {
    view.focus();
    click(point(1, 2));
    click(point(2, 2), { altKey: true });
    check(String(heads()) === String([at(1, 2), at(2, 2)]), `Option-click selected ${heads()}`);
    await wait(() => parent.querySelectorAll('.cm-cursorLayer .cm-cursor').length === 2, 'Secondary caret was not drawn');
    document.execCommand('insertText', false, '+');
    await wait(() => view.state.sliceDoc().startsWith('fi+rst row\not+her row'), 'Typing did not reach both cursors');
    check(undo(view) && view.state.sliceDoc() === text && heads().length === 2, 'Undo did not restore both ranges and text');
    const link = view.contentDOM.querySelector('[data-note="Target"]');
    const box = link.getBoundingClientRect();
    click({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 }, { altKey: true }, link);
    check(followed === 0 && heads().length === 3, 'Option-click followed a wiki link instead of adding a cursor');
    click(point(3, 0));
    check(heads().length === 1 && heads()[0] === at(3, 0), 'Plain click did not clear extra cursors');
    const mac = /Mac/.test(navigator.platform);
    key('ArrowUp', { altKey: true, metaKey: mac, ctrlKey: !mac });
    check(String(heads()) === String([at(2, 0), at(3, 0)]), 'Keyboard add-cursor did not select the row above');
    key('Escape');

    drag(point(1, 1), point(3, 4), { altKey: true, shiftKey: true }, 1);
    check(String(spans()) === 'irs,the,hir', `Option+Shift drag selected ${spans()}`);
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'XYZ');
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    // Firefox can discard the supplied text on synthetic ClipboardEvents.
    // Restore the fixture payload so the same editor paste handler runs in both engines.
    if (paste.clipboardData?.getData('text/plain') !== 'XYZ') Object.defineProperty(paste, 'clipboardData', { value: clipboardData });
    view.contentDOM.dispatchEvent(paste);
    check(view.state.sliceDoc().startsWith('fXYZt row\noXYZr row\ntXYZd row'), 'Paste did not replace all selected columns');
    check(undo(view) && view.state.sliceDoc() === text, 'Column edit was not one undo step');
    key('Escape');
    check(heads().length === 1 && view.state.selection.main.empty, 'Escape left a selection or extra cursors');
    drag(point(3, 3), point(1, 3), { button: 1 }, 4);
    check(String(heads()) === String([at(1, 3), at(2, 3), at(3, 3)]) && spans().every(span => !span), `Middle drag selected ${heads()}`);
    key('Backspace');
    check(view.state.sliceDoc().startsWith('fist row\noter row\nthrd row'), 'Backspace did not edit all cursors');

    view.setState(state(false, true));
    view.focus();
    click(point(1, 0));
    click(point(2, 0), { altKey: true });
    const cm = getCM(view);
    key('x');
    check(view.state.sliceDoc().startsWith('irst row\nther row') && heads().length === 2, 'Vim Normal edit did not reach all cursors');
    Vim.multiSelectHandleKey(cm, 'i', 'user');
    document.execCommand('insertText', false, '+');
    await wait(() => view.state.sliceDoc().startsWith('+irst row\n+ther row'), 'Vim Insert did not edit all cursors');
    key('Escape');
    check(!cm.state.vim.insertMode && heads().length === 1, 'Vim Escape did not exit Insert and clear cursors');
    return { optionClick: true, rectangles: true, editAndUndo: true, vim: true };
  } finally { view.destroy(); parent.remove(); }
})
