// With Vite running: swift scripts/webkit-smoke.swift scripts/viewer-escape.js
// Escape returns from every kind of file opened in the Gallery, leaving an edited field first.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { workbookFixture } = await import('/scripts/workbook-fixture.ts').then(m => ({ workbookFixture: Object.values(m).find(v => typeof v === 'function') }));
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const root = '/Synthetic/Viewer escape';
  const text = value => new TextEncoder().encode(value).buffer;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << >> >>'];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  pdf += `xref\n0 4\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
  const book = workbookFixture ? await workbookFixture() : undefined;
  const bookBytes = book && (book instanceof ArrayBuffer ? book : book.buffer.slice(book.byteOffset, book.byteOffset + book.byteLength));
  const files = { 'Image.svg': text('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60"/></svg>'),
    'Report.pdf': text(pdf), 'Board.canvas': text('{"nodes":[{"id":"a","type":"text","x":0,"y":0,"width":100,"height":80}]}'),
    'Sound.mp3': text('ID3'), 'Clip.mp4': text('no video'), ...(bookBytes ? { 'Book.xlsx': bookBytes } : {}) };
  const notes = { 'Data.csv': 'a,b\n1,2\n', 'Code.js': 'const a = 1;' };
  const summary = path => ({ id: `vault-${path}`, path, title: path, group: 'Workspace', modifiedMs: 1 });
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Viewer escape' };
    if (command === 'vault_catalog') return { notes: Object.keys(notes).map(summary), folders: [], attachments: Object.keys(files), attachmentTimes: {} };
    if (command === 'read_note') { const path = args.id.slice(6); return { summary: summary(path), revision: '1', text: notes[path] }; }
    if (command === 'read_vault_attachment') return files[args.path].slice(0);
    if (command === 'read_editable_file') { const out = new Uint8Array(64 + files[args.path].byteLength); out.fill(97, 0, 64); out.set(new Uint8Array(files[args.path]), 64); return out.buffer; }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  localStorage.setItem(key, JSON.stringify({ active: '', tabs: [], rail: true, railView: 'files' }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const settle = async () => { for (let i = 0; i < 8; i++) await frame(); };
  const wait = async (test, message) => { for (let i = 0; i < 300; i++) { const value = test(); if (value) return value; await frame(); } throw Error(message); };
  const assert = (value, message) => { if (!value) throw Error(message); };
  const escape = (options = {}, target = document.activeElement) => target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options }));
  const gallery = () => find('#vault-gallery:not([inert])');
  const card = path => gallery()?.querySelector(`[data-gallery-note$="${path}"]`);
  const open = async (path, ready) => {
    (await wait(() => card(path), `No card for ${path}`)).click();
    await wait(() => !gallery() && find(ready), `${path} did not open`);
    await settle();
  };
  const back = async path => { await wait(gallery, `Escape did not return from ${path}`); await wait(() => document.activeElement === card(path), `Focus did not return to ${path}`); };
  const checked = [];
  try {
    (await wait(() => find('.rail-gallery:not(:disabled)'), 'No Gallery button')).click();
    const views = [['Image.svg', '.attachment-image-scroll img'], ['Report.pdf', '.pdfViewer .page'], ['Board.canvas', '.attachment-media svg'],
      ['Sound.mp3', '.attachment-media audio, [role=alert]'], ['Clip.mp4', '.attachment-media video, [role=alert]'],
      ...(bookBytes ? [['Book.xlsx', '.spreadsheet-pane textarea']] : []), ['Data.csv', '.spreadsheet-pane textarea'], ['Code.js', '#note-editor .cm-content']];
    for (const [path, ready] of views) {
      await open(path, ready);
      escape({ repeat: true });
      await settle();
      assert(!gallery(), `Holding Escape left ${path}`);
      escape();
      await back(path);
      checked.push(path);
    }
    await open('Image.svg', '.attachment-image-scroll img');
    find('.attachment-pane [aria-label="Zoom in"]').focus();
    escape();
    await back('Image.svg');
    await open('Image.svg', '.attachment-image-scroll img');
    document.activeElement.blur();
    escape({}, document.body);
    await back('Image.svg');
    for (const [path, ready, field] of [['Report.pdf', '.pdfViewer .page', '[aria-label="PDF page"]'], ['Data.csv', '.spreadsheet-pane textarea', '.spreadsheet-pane textarea']]) {
      await open(path, ready);
      (await wait(() => find(`${field}:not(:disabled)`), 'No field')).focus();
      escape();
      await settle();
      assert(!gallery() && !document.activeElement.matches('input, textarea'), `First Escape should only leave the field in ${path}`);
      escape();
      await back(path);
    }
    await open('Data.csv', '.spreadsheet-pane textarea');
    document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert(document.activeElement.matches('textarea'), 'Enter did not start editing the table');
    escape(); await settle(); escape(); await back('Data.csv');
    // From the file tree there is no Gallery to go back to.
    find('.rail-dock [data-tree-path="Image.svg"]').click();
    await wait(() => !gallery() && find('.attachment-image-scroll img'), 'Tree did not open the image');
    await settle();
    escape(); await settle();
    assert(!gallery(), 'Escape should not go back from a file opened in the tree');
    return { checked };
  } finally { await unmount(app); localStorage.removeItem(key); }
})
