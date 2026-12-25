// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-refresh.js
// Catalog refreshes must not blank, reload or remount previews that are already on screen.
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { emit } = await import('/node_modules/@tauri-apps/api/event.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const root = '/Synthetic/Busy Vault';
  const svg = color => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="80" height="60"><rect width="80" height="60" fill="${color}"/></svg>`).buffer;
  const times = { 'Still.svg': 1, 'Hot.svg': 1, 'Media/Nested.svg': 1 };
  const texts = { 'Code.js': ['const before = 1;', 1], 'Media/Note.md': ['Nested excerpt', 1], 'Noise.txt': ['noise', 1] };
  const reads = {};
  let catalogs = 0, broken = false, color = 'teal';
  const count = key => { reads[key] = (reads[key] ?? 0) + 1; };
  const summary = path => ({ id: path, path, title: path.split('/').pop().replace(/\.md$/, ''), group: 'Workspace', modifiedMs: texts[path][1] });
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return { kind: 'folder', root, name: 'Busy Vault' };
    if (command === 'vault_catalog') {
      catalogs++;
      return { notes: Object.keys(texts).map(summary), folders: ['Media'], attachments: Object.keys(times),
        attachmentTimes: Object.fromEntries(Object.entries(times).map(([path, modifiedMs]) => [path, { modifiedMs }])) };
    }
    if (command === 'read_note') { count(args.id); return { summary: summary(args.id), revision: '1', text: texts[args.id][0] }; }
    if (command === 'read_vault_attachment') {
      count(args.path);
      if (broken && args.path === 'Hot.svg') throw Error('Partly written');
      return svg(args.path === 'Hot.svg' ? color : 'navy');
    }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${root}`;
  localStorage.setItem(key, JSON.stringify({ active: '', tabs: [], rail: true, railView: 'files' }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const wait = async (test, message) => {
    for (let i = 0; i < 300; i++) { const result = test(); if (result) return result; await frame(); }
    throw Error(message);
  };
  const assert = (value, message) => { if (!value) throw Error(message); };
  const images = () => [...document.querySelectorAll('.gallery .attachment-preview img.ready')];
  const gaps = [];
  let watching = true;
  try {
    (await wait(() => document.querySelector('.rail-gallery:not(:disabled)'), 'Gallery button missing')).click();
    await wait(() => images().length === 3, 'Attachment previews did not load');
    await wait(() => document.querySelector('[data-gallery-note="Code.js"] code span'), 'Code was not highlighted');
    const still = document.querySelector('[data-gallery-note="attachment:Still.svg"] img');
    const nested = document.querySelector('[data-gallery-folder="Media"] img');
    const code = document.querySelector('[data-gallery-note="Code.js"] code');
    (async () => {
      while (watching) {
        if (images().length !== 3) gaps.push('attachment');
        if (!code.querySelector('span')) gaps.push('highlighting');
        if (document.querySelector('.gallery .preview-skeleton')) gaps.push('skeleton');
        await frame();
      }
    })();
    // Mutations catch blanks that begin and end between two frames.
    const mutations = new MutationObserver(() => {
      if (images().length !== 3) gaps.push('attachment');
      if (!code.querySelector('span')) gaps.push('highlighting');
    });
    mutations.observe(document.querySelector('.gallery'), { childList: true, subtree: true, attributes: true });
    const refresh = async () => {
      const before = catalogs;
      await emit('vault-files-changed', root);
      await wait(() => catalogs > before, 'Catalog did not refresh');
      for (let i = 0; i < 8; i++) await frame();
    };
    for (const surface of document.querySelectorAll('.gallery :is(.folder-preview, .gallery-code, .attachment-preview)')) {
      assert(getComputedStyle(surface).backgroundColor === getComputedStyle(surface.closest('.gallery-card')).backgroundColor,
        `${surface.className} does not match its card`);
    }
    const initialReads = { ...reads };
    for (let i = 0; i < 6; i++) { texts['Noise.txt'][1]++; await refresh(); }
    assert(reads['Still.svg'] === initialReads['Still.svg'] && reads['Media/Nested.svg'] === initialReads['Media/Nested.svg'],
      `Unchanged attachments were read again: ${JSON.stringify(reads)}`);
    assert(!gaps.length, `Previews blanked: ${[...new Set(gaps)]}`);

    const src = document.querySelector('[data-gallery-note="attachment:Hot.svg"] img').src;
    const hot = () => document.querySelector('[data-gallery-note="attachment:Hot.svg"] img');
    color = 'red'; times['Hot.svg']++;
    texts['Code.js'] = ['const after = 2;', 2];
    await refresh();
    await wait(() => hot()?.src !== src, 'A changed attachment did not update');
    await wait(() => code.textContent === 'const after = 2;', 'Changed code did not update');
    const good = hot().src, before = reads['Hot.svg'];
    broken = true; times['Hot.svg']++;
    await refresh();
    await wait(() => reads['Hot.svg'] > before, 'The partly written attachment was not tried');
    for (let i = 0; i < 8; i++) await frame();
    assert(hot()?.src === good, 'A failed reload replaced a good preview');
    broken = false; times['Hot.svg']++;
    await refresh();
    await wait(() => hot()?.src !== good, 'The attachment did not recover');
    assert(!gaps.length, `Changed previews blanked: ${[...new Set(gaps)]}`);
    assert(still.isConnected && nested.isConnected, 'Unchanged images were remounted');
    mutations.disconnect();
    return { unchangedStay: true, changedSwapInPlace: true, failedReloadKeepsPreview: true };
  } finally {
    watching = false;
    await unmount(app);
    localStorage.removeItem(key);
  }
})
