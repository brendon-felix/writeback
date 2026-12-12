// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-gallery.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery', name: 'Synthetic Vault' };
  const notes = [
    ['home', 'Home', 'Home.md', 'Start here'],
    ['field', 'Field notes', 'Trips/Field notes.md', '# Lunch\n\nPack **water** and a map.'],
    ['checklist', 'Checklist', 'Trips/Plans/Checklist.md', 'Bring a compass'],
  ].map(([id, title, path, text]) => ({ summary: { id, title, path, group: 'Workspace', modifiedMs: 1 }, text, revision: '1' }));
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: ['Trips', 'Trips/Plans', 'Empty'], notes: notes.map(row => row.summary) };
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });

  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'home', tabs: ['home'], rail: true, railView: 'tabs' }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const rail = document.querySelector('.rail-dock');
  const gallery = () => document.getElementById('vault-gallery');
  const heading = () => gallery()?.querySelector('h1')?.textContent;
  const button = () => rail.querySelector('.rail-gallery');
  const folder = path => gallery()?.querySelector(`[data-gallery-folder="${path}"]`);
  const up = () => gallery().querySelector('[aria-label="Up one level"]');
  const content = () => document.querySelector('#note-editor .cm-content');
  const shot = () => document.querySelector('.gallery-motion > *');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 100; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(message);
  };
  const checkMotion = async (startWidth, endWidth) => {
    if (reduced) { assert(!shot(), 'Reduced motion still animated'); return; }
    const proxy = await wait(shot, 'Transition did not start');
    const animation = proxy.getAnimations().find(item => item.effect.getKeyframes().some(frame => frame.transform));
    assert(animation, 'Transition copy did not animate its geometry');
    animation.pause();
    animation.currentTime = 0;
    assert(Math.abs(proxy.getBoundingClientRect().width - startWidth) < 2, 'Transition started at the wrong width');
    animation.currentTime = animation.effect.getTiming().duration;
    assert(Math.abs(proxy.getBoundingClientRect().width - endWidth) < 2, 'Transition did not reach its destination');
    animation.finish();
    await wait(() => !shot(), 'Transition copy was not removed');
  };

  try {
    await wait(() => button() && !button().disabled && content()?.textContent.includes('Start here'), 'Vault did not load');
    const home = content();
    button().click();
    await wait(() => heading() === 'Synthetic Vault', 'Gallery did not open at the vault root');
    assert(folder('Trips').textContent.includes('Plans') && folder('Trips').textContent.includes('Checklist'), 'Folder did not show nested contents');
    assert(home.closest('.editor-frame').inert, 'Opening the gallery left the underlying editor interactive');
    button().click();
    await wait(() => !gallery(), 'Gallery did not close');
    assert(content() === home && !home.closest('.editor-frame').inert, 'Closing Gallery replaced or hid the prior editor');
    button().click();
    await wait(() => folder('Trips'), 'Gallery did not reopen');
    const paneWidth = gallery().getBoundingClientRect().width;
    const rootCardWidth = folder('Trips').getBoundingClientRect().width;
    folder('Trips').click();
    await wait(() => heading() === 'Trips', 'Folder did not open');
    await checkMotion(rootCardWidth, paneWidth);
    const note = await wait(() => {
      const card = gallery().querySelector('[data-gallery-note="field"]');
      return card?.textContent.includes('Pack water and a map.') && card;
    }, 'Note card did not render its Markdown excerpt');
    assert(note.textContent.includes('Lunch') && !note.textContent.includes('# Lunch'), 'Note card rendered Markdown source instead of an excerpt');
    up().click();
    await wait(() => heading() === 'Synthetic Vault', 'Up did not restore the parent');
    await checkMotion(paneWidth, rootCardWidth);
    assert(document.activeElement === folder('Trips'), 'Up did not restore focus to the folder card');
    folder('Empty').click();
    await wait(() => heading() === 'Empty' && gallery().textContent.includes('This folder is empty'), 'Empty folder had no empty state');
    up().click();
    await wait(() => folder('Trips'), 'Could not leave empty folder');
    folder('Trips').click();
    await wait(() => heading() === 'Trips', 'Could not open folder again');
    const field = gallery().querySelector('[data-gallery-note="field"]');
    const noteWidth = field.getBoundingClientRect().width;
    field.click();
    await wait(() => !gallery() && content()?.textContent.includes('Pack'), 'Note did not open in the editor');
    await checkMotion(noteWidth, paneWidth);
    const tab = id => rail.querySelector(`[data-tab-id="${id}"] .tab-main`);
    assert(tab('home') && tab('field')?.getAttribute('aria-current') === 'page', 'Opening a gallery note did not preserve the old tab');
    tab('home').click();
    await wait(() => content()?.textContent.includes('Start here'), 'Could not return to the original tab');
    return { reduced, result: 'Gallery previews, nested navigation, tab opening, focus, and motion passed' };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key);
    else localStorage.setItem(key, backup);
  }
})
