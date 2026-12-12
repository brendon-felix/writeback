// With Vite running: swift scripts/webkit-smoke.swift scripts/attachments.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic test/Attachments', name: 'Attachments' };
  const original = 'Original text.';
  const note = { summary: { id: 'vault-index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: original, revision: '1' };
  const copied = [];
  const onDisk = ['Downloads/Chart #1.png'];
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'list_notes') return [note.summary];
    if (command === 'vault_catalog') return { notes: [note.summary], folders: ['Downloads'] };
    if (command === 'read_note') return note;
    if (command === 'save_note') return { ...note, text: args.text };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_vault_attachments') return onDisk;
    if (command === 'read_vault_image') return png.buffer;
    if (command === 'import_attachment') {
      const n = new DataView(args.buffer).getUint32(0, true);
      const { name, root } = JSON.parse(new TextDecoder().decode(args.slice(4, 4 + n)));
      if (root !== vault.root || String(args.slice(4 + n)) !== String(png)) throw new Error('Import changed the path or file bytes');
      copied.push(name);
      return name;
    }
    if (command === 'import_dropped_attachments') {
      if (args.token !== 'synthetic-drop' || args.root !== vault.root) throw new Error('Native drop did not use its token and active vault');
      return { paths: ['Native.png'], errors: [] };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  try {
    (await wait(() => [...document.querySelectorAll('button')].find(button => button.textContent.trim() === 'Index.md'), 'Missing note')).click();
    const view = EditorView.findFromDOM(await wait(() => find('#note-editor > .cm-editor'), 'Missing editor'));
    const selectionToEnd = () => view.dispatch({ selection: { anchor: view.state.doc.length } });
    selectionToEnd();
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([png], 'Pasted.png', { type: 'image/png' }));
    view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    await wait(() => view.state.sliceDoc().includes('![[/Pasted.png]]'), 'Clipboard file was not embedded');
    const point = view.coordsAtPos(3);
    const x = point.left, y = (point.top + point.bottom) / 2;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([png], 'Dropped.png', { type: 'image/png' }));
    view.contentDOM.dispatchEvent(new DragEvent('drop', { dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    await wait(() => view.state.sliceDoc().includes('![[/Dropped.png]]'), 'DOM drop was not embedded');
    await emit('attachment-drop', { token: 'synthetic-drop', x, y });
    await wait(() => view.state.sliceDoc().includes('![[/Native.png]]'), 'Native drop was not embedded');
    selectionToEnd();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    (await wait(() => [...document.querySelectorAll('.workspace-settings[open] button')].find(button => button.textContent.trim() === 'Insert attachment'), 'Settings did not offer Insert attachment')).click();
    (await wait(() => find('.attachment-picker[open] [aria-label="Embed Downloads/Chart #1.png"]'), 'Missing downloaded attachment')).click();
    await wait(() => view.state.sliceDoc().includes('![](/Downloads/Chart%20%231.png)'), 'Downloaded attachment was not embedded in place');
    await wait(() => [...view.dom.querySelectorAll('img')].some(image => image.alt === 'Chart #1.png' && image.naturalWidth), 'Downloaded attachment did not render');
    if (String(copied) !== 'Pasted.png,Dropped.png') throw new Error(`Unexpected copies: ${copied}`);
    const keyUndo = new KeyboardEvent('keydown', { key: 'z', metaKey: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(keyUndo);
    await wait(() => !view.state.sliceDoc().includes('Chart%20%231.png'), 'Attachment insertion was not independently undoable');
    return { paste: true, drop: true, nativeDrop: true, downloaded: true, undo: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
