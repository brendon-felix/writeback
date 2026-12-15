// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-sort.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const vault = { kind: 'folder', root: '/Synthetic/Sort', name: 'Sorting' };
  const summaries = [['A', 1, 2], ['B', 3, 1], ['C', 2, 3]].map(([id, modifiedMs, createdMs]) =>
    ({ id, path: `${id}.md`, title: id, group: 'Workspace', modifiedMs, createdMs }));
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: ['Z', 'D'], notes: summaries };
    if (command === 'read_note') return { summary: summaries.find(note => note.id === args.id), revision: '1', text: 'Example' };
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'A', tabs: ['A'], rail: true, railView: 'files' }));
  const make = () => mount(Workspace, { target: document.getElementById('app') });
  let app = make();
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 100; ++i) {
      const value = test();
      if (value) return value;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(message);
  };
  const fileOrder = () => [...document.querySelectorAll('.rail-dock [data-tree-path$=".md"]')].map(node => node.dataset.treePath[0]).join('');
  const galleryOrder = () => [...document.querySelectorAll('#vault-gallery:not([inert]) [data-gallery-note]')].map(node => node.dataset.galleryNote).join('');
  const actions = ['File name (A to Z)', 'File name (Z to A)', 'Modified time (new to old)', 'Modified time (old to new)', 'Created time (new to old)', 'Created time (old to new)'];
  const orderings = ['ABC', 'CBA', 'BCA', 'ACB', 'CAB', 'BAC'];
  async function sort(label, index, checked) {
    const trigger = document.querySelector(`[aria-label="${label}"]`);
    trigger.click();
    const menu = await wait(() => document.querySelector('.note-menu[open] [role=menu]'), `${label} menu did not open`);
    const items = [...menu.querySelectorAll('[role=menuitemradio]')];
    assert(items.map(item => item.textContent.trim()).join('|') === actions.join('|'), 'Expected six sort choices');
    assert([...menu.children].map(node => node.tagName).join(' ') === 'BUTTON BUTTON HR BUTTON BUTTON HR BUTTON BUTTON', 'Sort options were not divided into three pairs');
    assert(items.filter(item => item.getAttribute('aria-checked') === 'true').length === 1 && items[checked].getAttribute('aria-checked') === 'true', 'Wrong selected sort');
    items[index].click();
    assert(document.activeElement === trigger, 'Sort menu did not restore focus');
  }
  try {
    await wait(() => fileOrder() === 'ABC', 'Vault tree did not load');
    document.querySelector('.rail-dock .rail-gallery').click();
    await wait(() => galleryOrder() === 'ABC', 'Gallery did not load in filename order');
    for (let i = 1; i < actions.length; ++i) {
      await sort('Sort file tree', i, i - 1);
      await wait(() => fileOrder() === orderings[i], `File tree did not apply ${actions[i]}`);
      assert(galleryOrder() === 'ABC', 'Tree sort changed the Gallery');
    }
    await sort('Sort Gallery', 2, 0);
    await wait(() => galleryOrder() === 'BCA', 'Gallery did not sort by modified time');
    assert(fileOrder() === 'BAC', 'Gallery sort changed the tree');
    await unmount(app);
    app = make();
    await wait(() => fileOrder() === 'BAC' && galleryOrder() === 'BCA', 'Independent sort orders were not restored');
    return { sixOrders: true, groupedMenu: true, independent: true, persisted: true };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key); else localStorage.setItem(key, backup);
  }
})
