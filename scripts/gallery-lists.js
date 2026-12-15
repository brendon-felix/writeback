// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-lists.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery lists', name: 'Gallery lists' };
  const short = ['## Checklist', '', ...Array.from({ length: 10 }, (_, i) => `- [${i % 2 ? 'x' : ' '}] Task ${i + 1}`), '', 'After the checklist.'].join('\n');
  const long = ['## Directions', '', ...Array.from({ length: 30 }, (_, i) => `${i + 1}. Step ${i + 1}`)].join('\n');
  const intro = 'A short walk from the trailhead. '.repeat(9).trim();
  const notes = [['short', 'A Short', short], ['long', 'B Long', long], ['before', 'C Before', `${intro}\n\n${long}`]].map(([id, title, text]) => ({
    summary: { id, title, path: `${title}.md`, group: 'Workspace', modifiedMs: 1 }, text, revision: '1',
  }));
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: [], notes: notes.map(row => row.summary) };
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const saved = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'short', tabs: ['short'] }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const rect = element => element.getBoundingClientRect();
  async function fitted(id) {
    const card = await wait(() => document.querySelector(`[data-gallery-note="${id}"]`), `Missing card ${id}`);
    card.scrollIntoView({ block: 'nearest' });
    return wait(() => {
      const preview = card.querySelector('.note-preview');
      return preview?.style.maxHeight && preview;
    }, `No cutoff was applied to ${id}`);
  }
  try {
    (await wait(() => document.querySelector('.rail-gallery:not([disabled])'), 'Missing Gallery entry')).click();
    (await wait(() => document.querySelector('.gallery-grid'), 'Missing Gallery grid')).style.width = '340px';
    const complete = await fitted('short');
    const lastTask = [...complete.querySelectorAll('[data-preview-prose]')].find(row => row.textContent.trim() === 'Task 10');
    const after = complete.querySelector('.note-preview-content').lastElementChild;
    assert(lastTask && rect(lastTask).bottom - rect(complete).top > 190 && Math.abs(rect(lastTask).bottom - rect(complete).bottom) < 1,
      'The short checklist should finish past the target instead of losing items');
    assert(after.textContent.trim() === 'After the checklist.' && rect(after).top >= rect(complete).bottom - 1 && !complete.hasAttribute('data-preview-fade'),
      `A complete checklist should end cleanly before the next paragraph (last: ${JSON.stringify(after.textContent)}, next top: ${rect(after).top}, preview bottom: ${rect(complete).bottom})`);

    const faded = await fitted('long');
    const rows = [...faded.querySelectorAll('[data-preview-prose]')];
    const visibleRows = rows.filter(row => rect(row).bottom <= rect(faded).bottom + 1);
    assert(faded.hasAttribute('data-preview-fade') && rect(faded).height <= 381 && rect(faded).height > 300,
      'An oversized opening list should use the bounded fade');
    assert(visibleRows.length > 2 && visibleRows[0].textContent.trim() === 'Directions' && visibleRows[1].textContent.includes('Step 1') && visibleRows.length < rows.length,
      'The fade should show the heading and several list items, not the heading alone');

    const clipped = await fitted('before');
    const [opening, heading] = clipped.querySelectorAll('[data-preview-prose]');
    assert(rect(opening).height >= 95 && rect(opening).height < 190 && Math.abs(rect(opening).bottom - rect(clipped).bottom) < 1,
      `Expected to end after the preceding paragraph, got ${rect(opening).height}px of prose and ${rect(clipped).height}px of preview`);
    assert(heading.textContent.trim() === 'Directions' && rect(heading).top >= rect(clipped).bottom - 1 && !clipped.hasAttribute('data-preview-fade'),
      'A clean cutoff should leave the oversized list and its heading out together');
    return { completeList: true, fadedList: true, skippedHeadingAndList: true };
  } finally {
    await unmount(app);
    if (saved === null) localStorage.removeItem(key); else localStorage.setItem(key, saved);
  }
})
