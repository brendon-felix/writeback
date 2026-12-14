// With Vite running: swift scripts/webkit-smoke.swift scripts/property-caret.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  const { propertyControls, propertyDisplay, propertyView } = await import('/src/property-preview.ts');
  const text = ['---', 'aliases: [Wave]', '---', '# Wave', '',
    'A long paragraph about waves and charged particles. '.repeat(5), '', 'Types of waves:',
    '- Radio waves', '- Microwaves', '- Infrared', '- Visible light', '- Ultraviolet', '- X-rays'].join('\n');
  const parent = document.body.appendChild(document.createElement('div'));
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0;width:650px;height:535px';
  const view = new EditorView({ parent, state: newEditorState(text, { anchor: 0, head: 0 }, true, true, { onUpdate() {}, follow() {} }) });
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const cursorLine = () => view.state.doc.lineAt(view.state.selection.main.head).number;
  try {
    view.dispatch({ effects: propertyView.reconfigure([
      propertyDisplay.of('visible'), propertyControls.of({ save() {}, source() {}, follow() {}, openWeb() {}, searchTag() {} }),
    ]) });
    await frame(); await frame();
    assert(view.contentDOM.querySelector('.wb-properties'), 'Properties panel was not rendered');
    view.scrollDOM.scrollTop = 90;
    await frame(); await frame();
    const line = [...view.contentDOM.querySelectorAll('.cm-line')].find(el => el.textContent.includes('Microwaves'));
    const node = document.createTreeWalker(line, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange(); range.setStart(node, 2); range.setEnd(node, 3);
    const rect = range.getBoundingClientRect();
    const point = { clientX: (rect.left + rect.right) / 2, clientY: (rect.top + rect.bottom) / 2 };
    line.dispatchEvent(new MouseEvent('mousedown', { ...point, bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 }));
    document.dispatchEvent(new MouseEvent('mouseup', { ...point, bubbles: true, button: 0, detail: 1 }));
    assert(cursorLine() === 10, `Click below Properties landed on line ${cursorLine()} instead of 10`);
    for (const [key, expected] of [['j', 11], ['k', 10], ['k', 9]]) {
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      assert(cursorLine() === expected, `Vim ${key} landed on line ${cursorLine()} instead of ${expected}`);
    }
    return { click: true, vim: true };
  } finally { view.destroy(); parent.remove(); }
})
