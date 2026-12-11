// With Vite running, verify the real task status picker in Playwright or WKWebView.
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { undo } = await import('/node_modules/.vite/deps/@codemirror_commands.js');
  const { newEditorState } = await import('/src/editor.ts');
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:700px';
  document.body.append(host);
  const text = 'Tasks\n\n- [ ] Plan\n- [/] Active';
  const view = new EditorView({ parent: host, state: newEditorState(text, { anchor: 0, head: 0 }, true, true, { onUpdate() {}, follow() {} }) });
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  try {
    const [regular, alternate] = host.querySelectorAll('.wb-checkbox');
    const popup = () => host.querySelector('.wb-task-status[open]');
    regular.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    assert(popup()?.querySelectorAll('button').length === 22, 'Right-click did not open the status picker');
    const selected = popup().querySelector('[aria-pressed="true"]');
    assert(selected.textContent.startsWith('To do') && document.activeElement === selected, 'Current status was not focused');
    selected.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }));
    assert(document.activeElement.textContent.startsWith('In progress'), 'Arrow keys should move through the status grid');
    [...popup().querySelectorAll('button')].find(button => button.textContent.startsWith('Scheduled')).click();
    assert(!popup() && view.state.sliceDoc() === 'Tasks\n\n- [<] Plan\n- [/] Active', 'Selecting a status should change only its marker');
    assert(undo(view) && view.state.sliceDoc() === text, 'Status changes must undo as one edit');
    alternate.click();
    assert(popup()?.querySelector('[aria-pressed="true"]').textContent.startsWith('In progress'), 'Alternate icons should open their status picker');
    popup().dispatchEvent(new Event('cancel', { cancelable: true }));
    assert(!popup() && view.state.sliceDoc() === text, 'Cancel should preserve the existing status');
    regular.click();
    assert(!popup() && view.state.sliceDoc() === text.replace('[ ]', '[x]'), 'Ordinary tasks must still toggle on click');
    return { statusCount: 22, popup: true, undo: true, ordinaryToggle: true };
  } finally { view.destroy(); host.remove(); }
})
