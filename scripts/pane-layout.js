// With Vite running, navigate to /scripts/webkit-fixture.html, then run in WebKit.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const storage = 'writeback.layout.1';
  const saved = localStorage.getItem(storage);
  try {
    localStorage.removeItem(storage);
    mockWindows('main');
    let savedText;
    const notes = ['welcome', 'course', 'project', 'extra'].map(id => ({ id, title: id, group: 'Workspace', modifiedMs: 0 }));
    mockIPC((command, args) => {
      if (command === 'get_workspace') return { kind: 'preview' };
      if (command === 'list_notes') return notes;
      if (command === 'read_note') return { summary: notes.find(note => note.id === args.id), text: args.id === 'welcome' && savedText ? savedText : `Test note ${args.id}`, revision: '1' };
      if (command === 'save_note') {
        savedText = args.text;
        return { summary: notes.find(note => note.id === args.id), revision: '2' };
      }
      if (command === 'pending_local_files') return { notes: [], errors: [] };
    }, { shouldMockEvents: true });
    await import('/src/styles.css');
    const { default: Workspace } = await import('/src/Workspace.svelte');
    const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
    const start = () => mount(Workspace, { target: document.getElementById('app') });
    const app = start();
    const wait = async (test, failure) => {
      for (let i = 0; i < 50; i++) { if (test()) return; await new Promise(resolve => requestAnimationFrame(resolve)); }
      throw new Error(failure);
    };
    const assert = (condition, failure) => { if (!condition) throw new Error(failure); };
    const list = () => [...document.querySelectorAll('.view-pane')];
    const editor = () => document.querySelector('.cm-content');
    await wait(editor, 'Initial editor missing');
    const original = editor();
    const button = note => document.querySelector(`.rail-dock [data-tab-id="${note}"] .tab-main`);
    const send = (target, type, data, x, y) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data, clientX: x, clientY: y }));
    const transfer = new DataTransfer();
    const initial = list()[0];
    const bounds = initial.getBoundingClientRect();
    const x = bounds.right - 25, y = bounds.top + bounds.height / 2;
    send(button('course'), 'dragstart', transfer, 0, 0);
    send(original, 'dragover', transfer, x, y);
    await wait(() => initial.querySelector('.pane-drop-preview.visible[data-zone="right"]'), 'Right split preview missing');
    const preview = initial.querySelector('.pane-drop-preview.visible');
    await new Promise(resolve => setTimeout(resolve, 220));
    const highlighted = preview.getBoundingClientRect();
    assert(highlighted.left > bounds.left + bounds.width / 2, 'Preview is not on the right half');
    assert(preview.textContent.includes('course'), 'Preview should label the dropped note');
    send(original, 'drop', transfer, x, y);
    await wait(() => list().length === 2 && document.querySelectorAll('.cm-content').length === 2, 'Drop did not open a second editor');
    assert(original.isConnected && original.textContent.includes('welcome'), 'Splitting must keep the original editor mounted');
    await wait(() => document.querySelector('.current-pane .cm-content')?.textContent.includes('course'), 'New pane did not become active');
    await wait(() => document.activeElement === document.querySelector('.current-pane .cm-content'), 'New editor did not gain keyboard focus');
    const destination = document.querySelector('.current-pane');
    const closeTo = (actual, expected) => Math.abs(actual - expected) < 6;
    await wait(() => closeTo(destination.getBoundingClientRect().left, highlighted.left) && closeTo(destination.getBoundingClientRect().top, highlighted.top), 'Preview did not align with the final pane');
    const divider = document.querySelector('.pane-divider');
    divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    await wait(() => divider.getAttribute('aria-valuenow') === '55', 'Split divider did not resize');
    assert(JSON.parse(localStorage.getItem(storage)).panes.ratio === .55, 'Pane geometry was not saved');
    document.querySelector('[aria-label="Close pane: course"]').click();
    await wait(() => list().length === 1, 'Closing did not collapse the split');
    assert(editor() === original, `Closing replaced the other editor (connected: ${original.isConnected}, content: ${editor()?.textContent})`);
    assert(button('course'), 'Closing a pane must not close its tab');
    await wait(() => initial.getBoundingClientRect().width > bounds.width - 2, 'Remaining pane did not expand');
    document.querySelector('.rail-dock [aria-label="Show files"]').click();
    await wait(() => !document.querySelector('.rail-dock .rail-files-view').hidden, 'Files view did not appear');
    const file = [...document.querySelectorAll('.rail-dock .file-row')].find(row => row.textContent.trim() === 'extra');
    const nextTransfer = new DataTransfer();
    const full = initial.getBoundingClientRect();
    send(file, 'dragstart', nextTransfer, 0, 0);
    send(initial, 'dragover', nextTransfer, full.left + full.width / 2, full.bottom - 20);
    await wait(() => initial.querySelector('.pane-drop-preview.visible[data-zone="bottom"]'), 'File row did not preview a stacked split');
    send(initial, 'drop', nextTransfer, full.left + full.width / 2, full.bottom - 20);
    await wait(() => list().length === 2 && document.querySelectorAll('.cm-content').length === 2, 'File row did not open a stacked pane');
    const stacked = list().find(pane => pane.textContent.includes('Test note extra'));
    await wait(() => stacked.getBoundingClientRect().top > initial.getBoundingClientRect().top + 20, 'Stacked pane did not land below the target');
    const center = initial.getBoundingClientRect();
    const swap = new DataTransfer();
    send(stacked.querySelector('.pane-name'), 'dragstart', swap, 0, 0);
    send(initial, 'dragover', swap, center.left + center.width / 2, center.top + center.height / 2);
    await wait(() => initial.querySelector('.pane-drop-preview.visible[data-zone="center"]'), 'Center swap preview missing');
    send(initial, 'drop', swap, center.left + center.width / 2, center.top + center.height / 2);
    await wait(() => list()[0] === stacked, 'Center drop did not swap the two panes');
    original.focus();
    await wait(() => document.querySelector('.current-pane .cm-content') === original, 'Focusing the other editor did not activate its pane');
    const view = EditorView.findFromDOM(original.closest('.cm-editor'));
    view.dispatch({ changes: { from: view.state.doc.length, insert: ' **edited**' } });
    await wait(() => savedText === 'Test note welcome **edited**', 'Edit in newly active pane did not autosave exact Markdown');
    const layout = JSON.parse(localStorage.getItem(storage));
    await unmount(app);
    start();
    await wait(() => document.querySelectorAll('.cm-content').length === 2, 'Saved layout did not restore both editors');
    await wait(() => document.querySelector('.current-pane .cm-content')?.textContent.includes('edited'), 'Saved active pane and note text did not restore');
    assert(JSON.parse(localStorage.getItem(storage)).panes.id === layout.panes.id, 'Restoring regenerated the saved layout');
    return { preview: true, bothEditors: true, resize: true, restore: true, close: true, fileDrop: true, swap: true, save: true };
  } finally {
    if (saved === null) localStorage.removeItem(storage);
    else localStorage.setItem(storage, saved);
  }
})
