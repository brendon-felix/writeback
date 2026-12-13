// With Vite running: swift scripts/webkit-smoke.swift scripts/properties.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, undo, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const root = '/Synthetic test/Properties';
  const original = '---\n# Keep me\npriority: 2 # intact\nfavorite: false\nrelated: "[[Target]]"\ntags: [personal]\ncssclasses: [special]\n---\n\n# Property fixture\nA <span class="sample">sample</span>.';
  const note = (id, name, text) => ({ summary: { id, title: name, path: `${name}.md`, group: 'Workspace', modifiedMs: 0 }, text, revision: '1' });
  const fixture = note('fixture', 'Property fixture', original);
  const target = note('target', 'Target', '# Linked target');
  const other = note('other', 'Other', '---\npriority:\n---\n\n# Another note');
  const notes = [fixture, target, other];
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Properties' };
    if (command === 'vault_catalog') return { notes: notes.map(row => row.summary), folders: [] };
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'save_note') {
      const row = notes.find(row => row.summary.id === args.id);
      if (row.revision !== args.revision) throw Error('Stale fixture revision');
      row.text = args.text;
      row.revision = String(Number(row.revision) + 1);
      return { ...row };
    }
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  const keys = [key, `${key}.expanded`, `${key}.properties-mode`, `${key}.property-types`, `${key}.html-snippet`];
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  keys.forEach(key => localStorage.removeItem(key));
  localStorage.setItem(`${key}.html-snippet`, '.special .sample { color: teal; }');
  const wait = async (test, message) => {
    for (let i = 0; i < 180; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw Error(message); };
  const editor = () => document.querySelector('#note-editor > .cm-editor');
  const panel = () => editor()?.querySelector('.wb-properties');
  const current = () => editor() && EditorView.findFromDOM(editor()).state.sliceDoc();
  const form = () => panel()?.querySelector('.wb-property-form');
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(e => e.textContent.trim() === text);
  const keypress = key => window.dispatchEvent(new KeyboardEvent('keydown', { key, [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
  const fill = (input, value) => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); };
  const open = async (name, body) => {
    (await wait(() => button(`${name}.md`, document.querySelector('.rail-dock')), `Missing note ${name}`)).click();
    await wait(() => current()?.includes(body), `Failed to open ${name}`);
  };
  const app = mount(Workspace, { target: document.getElementById('app') });
  try {
    await open('Property fixture', '# Property fixture');
    await wait(panel, 'Visible properties missing');
    assert(getComputedStyle(editor().querySelector('.wb-author-html-sample')).color === 'rgb(0, 128, 128)', 'cssclasses did not scope the snippet');
    panel().querySelector('[aria-label="favorite"]').click();
    await wait(() => current().includes('favorite: true'), 'Checkbox did not update YAML');
    assert(undo(EditorView.findFromDOM(editor())) && current() === original, 'Undo did not restore original YAML');
    panel().querySelector('[aria-label="Edit property priority"]').click();
    const edit = await wait(form, 'Missing inline property editor');
    assert(!document.querySelector('dialog[open]'), 'Editing a property opened a modal');
    assert(document.activeElement === edit.querySelector('[aria-label="Property value"]'), 'Value was not focused');
    const type = edit.querySelector('[aria-label="Property type"]');
    type.value = 'text';
    type.dispatchEvent(new Event('change', { bubbles: true }));
    fill(edit.querySelector('[aria-label="Property value"]'), 'urgent');
    button('Save property', edit).click();
    await wait(() => current().includes('priority: "urgent" # intact'), 'Edit did not preserve the inline comment');
    await open('Other', '# Another note');
    await wait(() => panel()?.querySelector('dt[title="priority · text"]'), 'Vault property type was not remembered');
    keypress(';');
    const add = await wait(form, 'Add property hotkey did not open the inline row');
    fill(add.querySelector('input'), 'aliases');
    const list = await wait(() => add.querySelector('textarea'), 'Aliases did not select the default list type');
    fill(list, 'Alternative name\nSecond name');
    button('Add property', add).click();
    await wait(() => current().includes('aliases:\n  - "Alternative name"\n  - "Second name"'), 'Alias list did not save');
    panel().querySelector('[aria-label="Edit property aliases"]').click();
    button('Remove property', await wait(form, 'Missing inline alias editor')).click();
    await wait(() => !current().includes('aliases:'), 'Remove did not edit YAML');
    await open('Property fixture', '# Property fixture');
    panel().querySelector('[aria-label="Open [[Target]]"]').click();
    await wait(() => current()?.includes('Linked target'), 'Property wikilink did not open its target');
    await open('Property fixture', '# Property fixture');
    panel().querySelector('[aria-label="Edit properties in Source"]').click();
    await wait(() => editor().classList.contains('wb-source'), 'Source did not activate');
    assert(current() === original.replace('priority: 2', 'priority: "urgent"'), 'Source bytes other than the property changed');
    document.querySelector('.display-toggle[aria-label="Switch to Live Preview"]').click();
    await wait(panel, 'Properties did not return in Live Preview');
    panel().querySelector('[aria-label="Add property"]').click();
    const draft = await wait(form, 'Add button did not open the inline row');
    draft.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    assert(!form() && document.activeElement === panel().querySelector('[aria-label="Add property"]'), 'Escape did not cancel the draft and restore focus');
    keypress(',');
    const settings = await wait(() => document.querySelector('.workspace-settings[open]'), 'Missing Settings');
    settings.querySelector('#settings-tab-editor').click();
    const mode = await wait(() => settings.querySelector('select'), 'Missing Properties setting');
    for (const option of ['hidden', 'source', 'visible']) {
      mode.value = option;
      mode.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => option === 'visible' ? !!panel() : !panel() && editor().textContent.includes('priority:') === (option === 'source'), `Wrong ${option} display mode`);
    }
    settings.querySelector('[aria-label="Close settings"]').click();
    keypress('s');
    await wait(() => fixture.text.includes('priority: "urgent" # intact'), 'Updated frontmatter did not reach the saver');
    return { editing: true, types: true, display: true, undo: true, save: true, links: true, scopedStyles: true };
  } finally {
    await unmount(app);
    for (const [k, value] of backup) value === null ? localStorage.removeItem(k) : localStorage.setItem(k, value);
  }
})
