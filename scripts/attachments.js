// With Vite running: swift scripts/webkit-smoke.swift scripts/attachments.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic test/Attachments', name: 'Attachments' };
  const original = 'Original text.';
  const note = { summary: { id: 'vault-index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: original, revision: '1' };
  const linked = { ...note.summary, id: 'vault-guide', title: 'Guide', path: 'Downloads/Guide.md' };
  const copied = [];
  const onDisk = ['Downloads/Chart #1.png', 'Downloads/Map.png'];
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg=='), c => c.charCodeAt(0));
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'list_notes') return [note.summary];
    if (command === 'vault_catalog') return { notes: [note.summary, linked], folders: ['Downloads'], attachments: [...onDisk, ...copied, 'Assets/Native.png'] };
    if (command === 'read_note') return note;
    if (command === 'save_note') return { ...note, text: args.text };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'list_vault_attachments') return onDisk;
    if (command === 'read_vault_image' || command === 'read_vault_attachment') return png.buffer;
    if (command === 'import_attachment') {
      const n = new DataView(args.buffer).getUint32(0, true);
      const { name, root, folder } = JSON.parse(new TextDecoder().decode(args.slice(4, 4 + n)));
      if (root !== vault.root || folder !== 'Assets' || String(args.slice(4 + n)) !== String(png)) throw new Error('Import ignored the configured folder or changed file bytes');
      const path = `${folder}/${name}`;
      copied.push(path);
      return path;
    }
    if (command === 'import_dropped_attachments') {
      if (args.token !== 'synthetic-drop' || args.root !== vault.root || args.folder !== 'Assets' || String(args.names) !== 'Native.png') throw new Error('Native drop did not use its token and configured folder');
      return { paths: ['Assets/Native.png'], errors: [] };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  const locationKey = `${key}.file-locations`;
  const previousLocation = localStorage.getItem(locationKey);
  localStorage.setItem(locationKey, JSON.stringify({ attachments: { mode: 'subfolder', subfolder: 'Assets' } }));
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
    const paste = () => {
      const event = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
      // Firefox strips files from a synthetic ClipboardEvent's DataTransfer.
      if (!event.clipboardData?.files.length) Object.defineProperty(event, 'clipboardData', { value: clipboardData });
      view.contentDOM.dispatchEvent(event);
    };
    const nameDialog = () => find('.attachment-names[open]');
    async function confirmName(name) {
      const dialog = await wait(nameDialog, 'Filename modal did not open');
      if (name) {
        const input = dialog.querySelector('input');
        input.value = name;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      dialog.querySelector('button[type="submit"]').click();
    }
    paste();
    (await wait(nameDialog, 'Paste did not prompt for a name')).querySelector('[aria-label="Cancel attachment import"]').click();
    await wait(() => !nameDialog(), 'Cancel did not close the filename modal');
    if (copied.length || view.state.sliceDoc() !== original) throw new Error('Cancel wrote a file or changed the note');
    paste();
    await confirmName('Clipboard draft.PNG');
    await wait(() => view.state.sliceDoc().includes('![[/Assets/Clipboard draft.png]]'), 'Clipboard filename or extension was not applied');
    const point = view.coordsAtPos(3);
    const x = point.left, y = (point.top + point.bottom) / 2;
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([png], 'Dropped.png', { type: 'image/png' }));
    view.contentDOM.dispatchEvent(new DragEvent('drop', { dataTransfer, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    await confirmName('Dropped chart');
    await wait(() => view.state.sliceDoc().includes('![[/Assets/Dropped chart.png]]'), 'DOM drop was not embedded');
    await emit('attachment-drop', { token: 'synthetic-drop', names: ['Native.png'], x, y });
    await confirmName();
    await wait(() => view.state.sliceDoc().includes('![[/Assets/Native.png]]'), 'Native drop was not embedded');
    selectionToEnd();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    (await wait(() => [...document.querySelectorAll('.workspace-settings[open] button')].find(button => button.textContent.trim() === 'Insert attachment'), 'Settings did not offer Insert attachment')).click();
    (await wait(() => find('.attachment-picker[open] [aria-label="Embed Downloads/Chart #1.png"]'), 'Missing downloaded attachment')).click();
    await wait(() => view.state.sliceDoc().includes('![](/Downloads/Chart%20%231.png)'), 'Downloaded attachment was not embedded in place');
    await wait(() => [...view.dom.querySelectorAll('img')].some(image => image.alt === 'Chart #1.png' && image.naturalWidth), 'Downloaded attachment did not render');
    if (String(copied) !== 'Assets/Clipboard draft.png,Assets/Dropped chart.png') throw new Error(`Unexpected copies: ${copied}`);
    const keyUndo = new KeyboardEvent('keydown', { key: 'z', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true });
    view.contentDOM.dispatchEvent(keyUndo);
    await wait(() => !view.state.sliceDoc().includes('Chart%20%231.png'), 'Attachment insertion was not independently undoable');
    const tree = () => find('.rail-dock .vault-tree');
    const row = path => [...tree().querySelectorAll('[data-tree-path]')].find(button => button.dataset.treePath === path);
    find('.rail-dock [aria-label="Show files"]').click();
    await wait(() => row('Downloads'), 'Missing attachment folder');
    if (!row(onDisk[0])) row('Downloads').click();
    await wait(() => row(onDisk[0]) && row(onDisk[1]) && row(linked.path), 'Missing tree files');
    for (const path of ['Downloads', linked.path, ...onDisk]) {
      row(path).dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    }
    await wait(() => tree().querySelectorAll('[aria-pressed=true]').length === 4, 'Files were not multi-selected');
    selectionToEnd();
    const before = view.state.sliceDoc();
    const at = view.coordsAtPos(1);
    const drag = (target, type, dataTransfer) => target.dispatchEvent(new DragEvent(type, {
      dataTransfer, clientX: at.left, clientY: (at.top + at.bottom) / 2, bubbles: true, cancelable: true,
    }));
    const internal = new DataTransfer();
    drag(row(onDisk[0]), 'dragstart', internal);
    if (drag(view.contentDOM, 'dragover', internal)) throw new Error('Editor did not accept vault file drag');
    drag(view.contentDOM, 'drop', internal);
    const inserted = await wait(() => {
      const text = view.state.sliceDoc();
      return text.includes('![](/Downloads/Chart%20%231.png)') && text.includes('![[/Downloads/Map.png]]') && text.includes('[[/Downloads/Guide.md|Guide]]') && text;
    }, 'Multi-selection did not insert attachment embeds and a note link');
    if (!inserted.includes('\n\n![](/Downloads/Chart%20%231.png)') || !inserted.startsWith(before.slice(0, 1) + '\n\n') || nameDialog() || copied.length !== 2) throw new Error('Tree drop did not use the drop point or tried to import existing files');
    drag(view.contentDOM, 'drop', internal);
    if (view.state.sliceDoc() !== inserted) throw new Error('A consumed drag could be replayed');
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    await wait(() => view.state.sliceDoc() === before, 'Tree drop was not undoable in one step');
    return { paste: true, drop: true, nativeDrop: true, downloaded: true, undo: true, vaultSelectionDrop: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
    if (previousLocation === null) localStorage.removeItem(locationKey); else localStorage.setItem(locationKey, previousLocation);
  }
})
