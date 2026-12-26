// With Vite running: swift scripts/webkit-smoke.swift scripts/source-files.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const { editorPaletteCommands } = await import('/src/editor-palette-commands.ts');
  await import('/src/styles.css');
  const root = '/Synthetic/Source files';
  const goSource = ['package main', '', 'func main() {', ...Array.from({ length: 10 }, (_, i) => `\tprintln(${i + 1})`), '}'].join('\n');
  const notes = Object.fromEntries([
    ['markdown', 'Home.md', 'Home', '# Markdown heading', 1],
    ['plain', 'Project/Readme.txt', 'Readme.txt', '---\n# Not a heading\n---\n- [ ] **literal**', 2],
    ['go', 'Project/main.go', 'main.go', goSource, 3],
    ['unknown', 'Other/settings.custom', 'settings.custom', '# Not a heading\nvalue = **literal**', 5],
    ['ts', 'Project/main.ts', 'main.ts', '// [[literal]]\r\nconst name: string = "hello";\r\n', 4],
  ].map(([id, path, title, text, modifiedMs]) => [id, { summary: { id, path, title, modifiedMs, group: 'Workspace' }, text, revision: '1' }]));
  const local = { summary: { id: 'outside', path: '/Synthetic/settings.json', title: 'settings.json', modifiedMs: 1, group: 'Files' }, text: '{"active": true}', revision: '1' };
  let saved;
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Source files' };
    if (command === 'vault_catalog') return { notes: Object.values(notes).map(note => note.summary), folders: ['Project', 'Other'] };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'read_note') return notes[args.id] ?? local;
    if (command === 'browse_local_file') return local;
    if (command === 'save_note') {
      saved = args;
      const note = notes[args.id];
      note.text = args.text;
      note.summary = { ...note.summary, modifiedMs: 10 };
      note.revision = '2';
      return note;
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'markdown', tabs: ['markdown'], rail: true, railView: 'files', live: true, modal: false }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const find = selector => document.querySelector(selector);
  const wait = async (test, message) => {
    for (let i = 0; i < 180; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw Error(message);
  };
  const assert = (ok, message) => { if (!ok) throw Error(message); };
  const gallery = () => find('#vault-gallery:not([inert])');
  const card = id => gallery()?.querySelector(`[data-gallery-note="${id}"]`);
  const sourceEditor = () => find('#note-editor > .wb-source-file');
  const back = () => find('[aria-label="View history"] button[aria-label="Back"]').click();
  try {
    await wait(() => find('#note-editor .wb-heading'), 'Markdown did not open in Live Preview');
    find('.rail-gallery').click();
    const folder = await wait(() => gallery()?.querySelector('[data-gallery-folder="Project"]'), 'Missing folder');
    assert([...folder.querySelectorAll('.folder-note-title')].map(node => node.textContent).join(',') === 'main.ts,main.go,Readme.txt', 'Source files were missing from folder recents');
    const folderPadding = getComputedStyle(folder).padding;
    folder.click();
    await wait(() => card('ts')?.querySelector('.wb-code-keyword') && card('go')?.querySelector('.wb-code-keyword'), 'Source cards did not highlight TypeScript and Go');
    assert(card('plain').querySelector('.plain-preview')?.textContent.includes('**literal**'), 'Plain text did not stay literal in Gallery');
    for (const id of ['plain', 'go', 'ts']) assert(getComputedStyle(card(id)).padding === folderPadding, `${id} preview should use folder card padding`);
    const font = id => getComputedStyle(card(id).querySelector('.source-preview code')).font;
    assert(font('plain') === font('go') && font('plain').includes('monospace'), 'Plain text preview should use the source file font');
    const goPreview = card('go').querySelector('.source-preview code');
    assert(goPreview.textContent === goSource.split('\n').slice(0, 11).join('\n'), 'Source preview should preserve up to 11 lines');
    card('ts').click();
    const editor = await wait(sourceEditor, 'Gallery did not open a source editor');
    const view = EditorView.findFromDOM(editor);
    assert(view.state.sliceDoc() === notes.ts.text && !find('.display-toggle'), 'Source editor changed file bytes or offered Live Preview');
    const keyword = [...editor.querySelectorAll('.wb-code-keyword')].find(span => span.textContent === 'const');
    assert(keyword && getComputedStyle(keyword).color !== getComputedStyle(keyword.parentElement).color && !editor.querySelector('.wb-wiki'), 'Source editor did not highlight code as code');
    const actions = editorPaletteCommands(view, undefined, false).map(command => command.id);
    assert(actions.includes('editor:undo') && !actions.includes('editor:toggle-bold'), 'Source editor offered Markdown formatting');
    view.dispatch({ changes: { from: view.state.doc.length, insert: '// end\r\n' } });
    await wait(() => saved?.id === 'ts', 'Source edits did not autosave');
    assert(saved.text === '// [[literal]]\r\nconst name: string = "hello";\r\n// end\r\n', 'Autosave changed source bytes or line endings');
    back();
    (await wait(() => card('plain'), 'Gallery did not return')).click();
    const raw = await wait(sourceEditor, 'Plain text did not open as source');
    assert(EditorView.findFromDOM(raw).state.sliceDoc() === notes.plain.text && !raw.querySelector('.wb-heading, .wb-checkbox, .wb-properties'), 'Plain text was treated as Markdown');
    find('.rail-gallery').click();
    await wait(gallery, 'Gallery did not reopen');
    if (!gallery().querySelector('[data-gallery-folder="Other"]')) document.querySelector('.breadcrumbs button').click();
    (await wait(() => gallery()?.querySelector('[data-gallery-folder="Other"]'), 'Missing folder of unknown files')).click();
    await wait(() => card('unknown')?.querySelector('.plain-preview')?.textContent.includes('**literal**'), 'Unknown text file had no literal preview');
    card('unknown').click();
    const unknown = await wait(() => sourceEditor()?.textContent.includes('Not a heading') && sourceEditor(), 'Unknown text file did not open as source');
    const unknownView = EditorView.findFromDOM(unknown);
    unknownView.dispatch({ changes: { from: unknownView.state.doc.length, insert: '!' } });
    await wait(() => saved?.id === 'unknown' && saved.text.endsWith('**!'), 'Unknown text file did not save');
    find('[aria-label="Show files"]').click();
    (await wait(() => find('.rail-dock [data-tree-path="Home.md"]'), 'Missing Markdown file tree row')).click();
    await wait(() => find('#note-editor .wb-heading') && find('.display-toggle'), 'Opening source changed Markdown Live Preview preference');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'O', code: 'KeyO', shiftKey: true, [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    await wait(() => sourceEditor() && find('.source-mode-label')?.textContent === 'JSON', 'Loose source file did not open in Source mode');
    return { highlightedGallery: true, plainText: true, crlfSave: true, markdownUnaffected: true, looseSource: true, unknownExtension: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
