// With Vite running: swift scripts/webkit-smoke.swift scripts/nested-vault-embeds.js
// Two vaults inside the open folder hold images with the same name. Each note shows its own; missing ones appear once added.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const root = '/Synthetic/Home';
  const svg = width => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20"><rect width="${width}" height="20"/></svg>`).buffer;
  const images = { 'Main/Files/Soup.svg': 31, 'Projects/Test/Files/Soup.svg': 47 };
  const notes = { 'Main/Main soup.md': 'Text\n\n![[Soup.svg]]\n\n![[Late.svg]]\n', 'Projects/Test/Test soup.md': 'Text\n\n![[Soup.svg]]\n' };
  const summary = path => ({ id: `vault-${path}`, path, title: path.split('/').pop().slice(0, -3), group: 'Workspace', modifiedMs: 1 });
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Home' };
    if (command === 'vault_catalog') return { notes: Object.keys(notes).map(summary), folders: ['Main', 'Main/Files', 'Projects', 'Projects/Test', 'Projects/Test/Files'],
      attachments: Object.keys(images), attachmentTimes: Object.fromEntries(Object.keys(images).map(path => [path, { modifiedMs: 1 }])) };
    if (command === 'read_note') { const path = args.id.slice(6); return { summary: summary(path), revision: '1', text: notes[path] }; }
    if (command === 'read_vault_attachment') { if (!images[args.path]) throw Error('Missing'); return svg(images[args.path]); }
    if (command === 'read_vault_image') throw Error('More than one attachment has this name');
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  localStorage.setItem(key, JSON.stringify({ active: '', tabs: [], rail: true, railView: 'files', live: true }));
  localStorage.setItem(`${key}.expanded`, JSON.stringify(['Main', 'Projects', 'Projects/Test']));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => { for (let i = 0; i < 300; i++) { const value = test(); if (value) return value; await new Promise(resolve => requestAnimationFrame(resolve)); } throw Error(message); };
  const widths = () => [...document.querySelectorAll('#note-editor .wb-image img')].map(img => img.naturalWidth).join(',');
  const open = async path => (await wait(() => document.querySelector(`.rail-dock [data-tree-path="${path}"]`), `No row for ${path}`)).click();
  try {
    await open('Main/Main soup.md');
    await wait(() => widths() === '31', 'The note did not show the image from its own vault');
    images['Main/Files/Late.svg'] = 63;
    await emit('vault-files-changed', root);
    await wait(() => widths() === '31,63', 'An image added later did not appear');
    await open('Projects/Test/Test soup.md');
    await wait(() => widths() === '47', 'The other vault did not show its own image');
    return { ownImage: true, lateImage: true };
  } finally { await unmount(app); localStorage.removeItem(key); localStorage.removeItem(`${key}.expanded`); }
})
