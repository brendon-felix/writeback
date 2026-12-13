// With Vite running: swift scripts/webkit-smoke.swift scripts/table-editing.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
  const parent = document.createElement('div');
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:540px;width:810px';
  document.body.append(parent);
  const source = 'Before\n\n|a|Middle| x | r |\n|---|:---:|:---|---:|\n|longer|z|🍎|1|\n|q|abc| |12345|\n\nAfter';
  const view = new EditorView({ parent, state: newEditorState(source, { anchor: 8, head: 8 }, true, true, { onUpdate() {}, follow() {} }) });
  const assert = (result, message) => { if (!result) throw new Error(message); };
  const table = () => parent.querySelector('table[role=grid]');
  const cell = (r, c) => table().rows[r].cells[c];
  const button = name => parent.querySelector(`button[aria-label="${name}"]`);
  const active = () => document.activeElement;
  const key = (key, options = {}) => active().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const context = (r, c) => {
    const rect = cell(r, c).getBoundingClientRect();
    cell(r, c).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 5, clientY: rect.top + 5 }));
    assert(parent.querySelector('.wb-table-context[open]'), 'Right-click did not open table actions');
  };
  const clip = (type, text) => {
    const data = new DataTransfer();
    if (text !== undefined) data.setData('text/plain', text);
    const event = new ClipboardEvent(type, { clipboardData: data, bubbles: true, cancelable: true });
    // Firefox uses an isolated clipboard for synthetic ClipboardEvents.
    Object.defineProperty(event, 'clipboardData', { value: data });
    active().dispatchEvent(event);
    return data.getData('text/plain');
  };
  try {
    for (let n = 0; n < 20 && !table(); n++) await new Promise(resolve => setTimeout(resolve, 16));
    assert(table() && view.state.sliceDoc() === source, 'A cursor in the table should not reveal or reformat raw source');
    const grid = getComputedStyle(table());
    const gridCell = getComputedStyle(cell(1, 1));
    assert(grid.borderCollapse === 'separate' && grid.borderSpacing === '0px' &&
      gridCell.borderTopWidth === '0px' && gridCell.borderLeftWidth === '0px' &&
      gridCell.borderRightWidth === '1px' && gridCell.borderBottomWidth === '1px', 'Internal grid edges should be drawn exactly once');
    cell(2, 2).dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
    const stroke = (r, c) => getComputedStyle(cell(r, c), '::after');
    assert(stroke(0, 0).borderTopLeftRadius === '5px' && stroke(0, 2).borderTopRightRadius === '5px' &&
      stroke(2, 0).borderBottomLeftRadius === '5px' && stroke(2, 2).borderBottomRightRadius === '5px', 'The selection did not round its four outside corners');
    assert(stroke(0, 1).borderTopWidth === '1px' && stroke(0, 1).borderLeftWidth === '0px' &&
      stroke(0, 1).borderTopLeftRadius === '0px' && stroke(1, 1).content === 'none', 'Selection outlined an internal edge');
    cell(1, 0).click();
    assert(stroke(0, 0).content === 'none', 'Opening a single cell left a multi-cell outline behind');
    const input = active();
    assert(input?.tagName === 'TEXTAREA' && input.value === 'longer', 'Click did not open the cell editor');
    input.value = '!';
    input.dispatchEvent(new InputEvent('input', { bubbles: true }));
    assert(active() === input && table(), 'Typing lost cell focus or revealed raw Markdown');
    assert(view.state.sliceDoc() === [
      'Before', '', '| a   | Middle | x   |     r |', '| --- | :----: | :-- | ----: |',
      '| !   |   z    | 🍎  |     1 |', '| q   |  abc   |     | 12345 |', '', 'After',
    ].join('\n'), 'Cell edit did not produce the reference padding');
    key('Tab');
    assert(active().value === 'z', 'Tab did not advance one cell');
    key('Escape');
    assert(active() === cell(1, 1), 'Escape did not leave editing mode');
    button('Select column 2').click();
    assert(clip('copy') === 'Middle\nz\nabc', 'Copy did not serialize the selected column');
    context(1, 1);
    button('Delete column').click();
    assert(table().rows[0].cells.length === 3 && !view.state.sliceDoc().includes('Middle'), 'Context action did not remove the selected column');
    key('z', { ctrlKey: true });
    assert(table().rows[0].cells.length === 4 && view.state.sliceDoc().includes('Middle'), 'Undo did not restore the column');
    button('Add row').click();
    assert(table().rows.length === 4, 'Add row did not append an empty row');
    button('Add column').click();
    assert(table()?.rows[0].cells.length === 5, `Add column did not append an empty column: ${table()?.rows[0].cells.length}\n${view.state.sliceDoc()}`);
    context(1, 0);
    button('Insert row below').click();
    assert(table().rows.length === 5 && !cell(2, 0).firstElementChild.textContent.trim(), 'Context menu did not insert below the clicked row');
    button('Select row 3').click();
    assert(table().rows[2].querySelectorAll('[aria-selected=true]').length === 5, 'Select row did not select the whole row');
    context(2, 0);
    button('Delete row').click();
    assert(table().rows.length === 4, 'Delete row did not remove the selected row');
    cell(3, 3).focus();
    cell(3, 3).click();
    clip('paste', 'A\tB\nC|D\tE');
    assert(table().rows.length === 5 && view.state.sliceDoc().includes('C\\|D'), 'Paste did not grow the table or escape pipes');
    assert(clip('cut') === 'A\tB\nC\\|D\tE' && !view.state.sliceDoc().includes('C\\|D'), 'Cut did not copy and clear the pasted range');
    const drag = new DataTransfer();
    button('Select column 5').dispatchEvent(new DragEvent('dragstart', { dataTransfer: drag, bubbles: true }));
    cell(0, 0).dispatchEvent(new DragEvent('drop', { dataTransfer: drag, bubbles: true, cancelable: true }));
    assert(!cell(0, 0).firstElementChild.textContent.trim() && cell(0, 1).firstElementChild.textContent.trim() === 'a',
      'Dragging an empty column shifted rendered values out of their Markdown positions');
    const beforeSource = view.state.sliceDoc();
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    assert(!table() && view.state.sliceDoc() === beforeSource, 'Source mode changed the table bytes');
    const crlf = 'Before\r\n\r\n| only |\r\n|---|\r\n| x |\r\n\r\nAfter';
    view.setState(newEditorState(crlf, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }));
    button('Add row').click();
    assert(table().rows.length === 3 && !/(?<!\r)\n/.test(view.state.sliceDoc()), 'A single-column edit did not preserve CRLF');
    return { cellEditing: true, padding: true, selection: true, contextMenu: true, clipboard: true, reorder: true, undo: true, source: true, crlf: true };
  } finally { view.destroy(); parent.remove(); }
})
