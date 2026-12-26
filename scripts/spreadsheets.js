// With Vite running: swift scripts/webkit-smoke.swift scripts/spreadsheets.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { workbookFixture } = await import('/scripts/workbook-fixture.ts');
  const { readWorkbook } = await import('/src/xlsx-table.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const root = '/Synthetic/Spreadsheets';
  let book = workbookFixture();
  let previousWorkbookRevision;
  let diskRevision = 'a'.repeat(64);
  const notes = Object.fromEntries([
    ['csv', 'Fruit.csv', '\ufeff"Name",Qty\r\nApple,3\r\n'], ['tsv', 'Notes.tsv', 'Key\tValue\nID\t001'],
  ].map(([id, path, text]) => [id, { summary: { id, path, title: path, group: 'Workspace', modifiedMs: 1 }, text, revision: '1' }]));
  mockWindows('main');
  mockIPC(async (command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Spreadsheets' };
    if (command === 'vault_catalog') return { folders: [], notes: Object.values(notes).map(note => note.summary), attachments: ['Budget.xlsx'] };
    if (command === 'read_note') return notes[args.id];
    if (command === 'save_note') {
      const note = notes[args.id];
      note.text = args.text;
      note.revision = String(Number(note.revision) + 1);
      note.summary.modifiedMs++;
      return note;
    }
    if (command === 'read_vault_attachment') return book.slice(0);
    if (command === 'read_editable_file') {
      const response = new Uint8Array(64 + book.byteLength);
      response.set(new TextEncoder().encode(diskRevision));
      response.set(new Uint8Array(book), 64);
      return response.buffer;
    }
    if (command === 'save_editable_file') {
      const payload = new Uint8Array(args);
      const size = new DataView(payload.buffer).getUint32(0, true);
      const header = JSON.parse(new TextDecoder().decode(payload.subarray(4, 4 + size)));
      if (header.path !== 'Budget.xlsx' || header.root !== root || header.revision !== diskRevision) throw Error('The workbook changed on disk.');
      previousWorkbookRevision = header.revision;
      book = payload.slice(4 + size).buffer;
      return diskRevision = 'b'.repeat(64);
    }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.removeItem(key);
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 250; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw Error(message);
  };
  const assert = (value, message) => { if (!value) throw Error(message); };
  const card = id => find(`#vault-gallery:not([inert]) [data-gallery-note="${id}"]`);
  const back = () => find('[aria-label="View history"] button[aria-label="Back"]').click();
  const cell = address => find(`.spreadsheet-pane textarea[aria-label="${address}"]`);
  const type = (address, value) => {
    const input = cell(address);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const save = () => [...document.querySelectorAll('.workbook-tools button')].find(button => button.textContent === 'Save workbook');
  try {
    (await wait(() => find('.rail-gallery:not([disabled])'), 'Missing Gallery entry')).click();
    await wait(() => card('csv')?.querySelector('.table-rows')?.textContent.includes('Apple') && card('tsv')?.querySelector('.table-rows')?.textContent.includes('001'), 'CSV/TSV did not render as table excerpts');
    await wait(() => card('attachment:Budget.xlsx')?.querySelector('.table-rows')?.textContent.includes('Apples'), 'XLSX did not render as a table excerpt');
    card('csv').click();
    await wait(() => cell('A2')?.value === 'Apple', 'CSV did not open in the grid');
    type('A2', 'Pears, fresh');
    await wait(() => notes.csv.revision === '2', 'CSV edit did not autosave');
    assert(notes.csv.text === '\ufeff"Name",Qty\r\n"Pears, fresh",3\r\n', 'CSV save changed surrounding bytes or line endings');
    find('[aria-label="Show Source"]').click();
    await wait(() => !find('.spreadsheet-pane') && find('#note-editor .cm-content')?.textContent.includes('Pears, fresh'), 'Source toggle did not show CSV');
    find('[aria-label="Show Table"]').click();
    await wait(() => cell('A2')?.value === 'Pears, fresh', 'Grid lost CSV edit after switching modes');
    back();
    (await wait(() => card('tsv'), 'Gallery did not return')).click();
    await wait(() => cell('B2')?.value === '001', 'TSV did not open in the grid');
    type('B2', '007');
    await wait(() => notes.tsv.revision === '2', 'TSV edit did not autosave');
    assert(notes.tsv.text === 'Key\tValue\nID\t007', 'TSV save stripped leading zeroes or tab delimiters');
    back();
    (await wait(() => card('attachment:Budget.xlsx'), 'Gallery did not return')).click();
    await wait(() => cell('A1')?.value === 'Apples', 'XLSX did not open in the workbook grid');
    assert(cell('C1').value === '6' && cell('C1').readOnly, 'Formula should show its cached value and be read-only');
    const selector = find('select[aria-label="Worksheet"]');
    selector.selectedIndex = 1;
    selector.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(() => cell('A1')?.value === 'Leave this alone', 'Could not switch worksheets');
    selector.selectedIndex = 0;
    selector.dispatchEvent(new Event('change', { bubbles: true }));
    await wait(() => cell('B1')?.value === '3', 'Could not return to first worksheet');
    type('B1', '7');
    (await wait(() => save() && !save().disabled && save(), 'Save Workbook did not become available')).click();
    await wait(() => previousWorkbookRevision && save()?.disabled && find('.workbook-tools [role="status"]')?.textContent === 'Saved', 'XLSX did not save');
    const reopened = readWorkbook(book);
    assert(reopened.grid(0).rows[0][1] === '7' && reopened.grid(1).rows[0][0] === 'Leave this alone', 'XLSX save failed or changed another sheet');
    diskRevision = 'c'.repeat(64);
    type('A1', 'Unsaved change');
    (await wait(() => save() && !save().disabled && save(), 'Missing workbook save')).click();
    await wait(() => find('.workbook [role="alert"]')?.textContent.includes('changed on disk'), 'Workbook conflict was not shown');
    assert(cell('A1').value === 'Unsaved change' && readWorkbook(book).grid(0).rows[0][0] === 'Apples', 'Workbook conflict lost the draft or overwrote the file');
    return { csv: true, tsv: true, xlsx: true, gallery: true, worksheets: true, conflict: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
