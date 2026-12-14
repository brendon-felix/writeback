// With Vite running: swift scripts/webkit-smoke.swift scripts/attachment-tabs.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const root = '/Synthetic test/Attachment tabs';
  const original = '# Index\n\n![[Assets/Diagram.png]]\n\n![[Assets/Report.pdf#page=2]]\n';
  const note = { summary: { id: 'vault-index', title: 'Index', path: 'Index.md', group: 'Workspace', modifiedMs: 0 }, text: original, revision: '1' };
  let files = ['Assets/Diagram.png', 'Assets/Report.pdf'];
  const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg=='), c => c.charCodeAt(0)).buffer;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  pdf += `xref\n0 5\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  const bytes = new TextEncoder().encode(pdf).buffer;
  const catalog = () => ({ notes: [note.summary], folders: ['Assets'], attachments: files });
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Attachment tabs' };
    if (command === 'vault_catalog') return catalog();
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note' && args.id === note.summary.id) return { ...note };
    if (command === 'save_note') return { ...note, text: args.text };
    if (command === 'read_vault_attachment' || command === 'read_vault_image') return (args.path.endsWith('.pdf') ? bytes : png).slice(0);
    if (command === 'change_vault_tree') {
      const { action } = args;
      if (action.path !== files[0] || action.parent !== 'Assets' || action.name !== 'Overview.png' || !action.updateLinks) throw Error(`Unexpected rename request ${JSON.stringify(action)}`);
      const from = note.text.indexOf('Assets/Diagram.png'), to = from + 'Assets/Diagram.png'.length;
      const insert = 'Assets/Overview.png';
      files = [insert, files[1]];
      note.text = note.text.slice(0, from) + insert + note.text.slice(to);
      note.revision = '2';
      return { ...catalog(), linkUpdates: [{ id: note.summary.id, previous: '1', revision: '2', changes: [{ from, to, insert }] }] };
    }
  }, { shouldMockEvents: true });
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 300; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw Error(`${message}: ${find('.attachment-stage [role="alert"]')?.textContent ?? ''}`);
  };
  const button = (text, selector = '.rail-dock button') => [...document.querySelectorAll(selector)].find(el => el.textContent.trim() === text);
  try {
    (await wait(() => button('Index.md'), 'Missing note')).click();
    const embed = await wait(() => find('#note-editor [aria-label="Open Diagram.png in a tab"]'), 'Missing image link');
    embed.focus();
    embed.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await wait(() => find('.attachment-pane img')?.naturalWidth, 'Dedicated image did not load');
    const reachesTopEdge = selector => Math.abs(find(selector).getBoundingClientRect().top - find('.top-edge').getBoundingClientRect().top) < 1;
    if (!reachesTopEdge('.attachment-image-scroll')) throw Error('Image view is clipped below the shared top edge');
    find('.attachment-pane [aria-label="Zoom in"]').click();
    await wait(() => find('.attachment-pane .attachment-fit')?.textContent === '125%', 'Image zoom did not change');
    find('.attachment-pane [aria-label="Rename attachment"]').click();
    const dialog = await wait(() => find('.vault-dialog[open]'), 'Rename did not open');
    const input = dialog.querySelector('input');
    input.value = 'Overview';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    dialog.querySelector('[type=submit]').click();
    await wait(() => find('.attachment-pane[aria-label="Overview.png preview"] img')?.naturalWidth, 'Renamed image tab did not follow its file');
    find('.rail-dock [aria-label="Show tabs"]').click();
    (await wait(() => button('Index', '.rail-dock .tab-main'), 'The original note was not kept open')).click();
    const view = EditorView.findFromDOM(await wait(() => find('#note-editor .cm-editor'), 'Missing note editor'));
    if (!view.state.sliceDoc().includes('![[Assets/Overview.png]]')) throw Error('Open note did not receive the link rewrite');
    const at = view.state.sliceDoc().indexOf('![[Assets/Report.pdf');
    view.dispatch({ selection: { anchor: at } });
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    const pageInput = () => find('.attachment-pane [aria-label="PDF page"]');
    await wait(() => pageInput()?.value === '2' && !!find('.pdfViewer [data-page-number="2"] canvas'), 'PDF.js did not open to the embedded page');
    if (!reachesTopEdge('.attachment-pdf-scroll')) throw Error('PDF view is clipped below the shared top edge');
    const pageTop = find('.pdfViewer [data-page-number="2"]').getBoundingClientRect().top;
    const toolbarBottom = find('.attachment-tools').getBoundingClientRect().bottom;
    if (pageTop < toolbarBottom - 1) throw Error(`PDF navigation landed under the toolbar: ${pageTop} < ${toolbarBottom}`);
    find('.attachment-pane [aria-label="Previous page"]').click();
    await wait(() => pageInput()?.value === '1', 'PDF page navigation did not work');
    const before = find('.attachment-pane .attachment-fit').textContent;
    find('.attachment-pane [aria-label="Zoom out"]').click();
    await wait(() => find('.attachment-pane .attachment-fit').textContent !== before, 'PDF zoom did not change');
    return { image: true, rename: true, linkUpdate: true, pdf: true, keyboard: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
