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
  const target = document.getElementById('app');
  let app = mount(Workspace, { target });
  const rail = () => document.querySelector('.rail-dock');
  const gallery = () => document.getElementById('vault-gallery');
  const heading = () => gallery()?.querySelector('h1')?.textContent;
  const button = () => rail().querySelector('.rail-gallery');
  const currentTab = () => rail().querySelector('.tab-main[aria-current=page]')?.closest('[data-tab-key]').dataset.tabKey;
  const tab = key => rail().querySelector(`[data-tab-key="${key}"] .tab-main`);
  const tabCount = () => rail().querySelectorAll('[data-tab-key]').length;
  const folder = path => gallery()?.querySelector(`[data-gallery-folder="${path}"]`);
  const up = () => gallery().querySelector('[aria-label="Up one level"]');
  const content = () => document.querySelector('#note-editor .cm-content');
  const pane = () => document.querySelector('.note-pane');
  const breadcrumb = () => pane().querySelector('.window-bar nav.breadcrumbs');
  const historyButton = label => pane().querySelector(`[aria-label="View history"] button[aria-label="${label}"]`);
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const wait = async (test, message) => {
    for (let i = 0; i < 100; i++) {
      const result = test();
      if (result) return result;
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    throw new Error(message);
  };
  const checkFlat = element => {
    const style = getComputedStyle(element);
    assert(style.backgroundColor === 'rgba(0, 0, 0, 0)' && style.borderTopWidth === '0px' && style.boxShadow === 'none',
      'Gallery preview has its own card surface');
  };
  const checkNoMotion = () => {
    assert(!pane().querySelector('.gallery-motion'), 'Gallery created a transition overlay');
    assert(!gallery()?.getAnimations({ subtree: true }).length, 'Gallery content animated');
  };

  try {
    await wait(() => button() && !button().disabled && content()?.textContent.includes('Start here'), 'Vault did not load');
    const first = currentTab();
    const sharedBreadcrumb = breadcrumb();
    button().click();
    await wait(() => heading() === 'Synthetic Vault', 'Gallery did not open at the vault root');
    assert(breadcrumb() === sharedBreadcrumb && breadcrumb().getAttribute('aria-label') === 'Gallery path', 'Gallery did not reuse the existing breadcrumb');
    assert(!gallery().querySelector('.gallery-path, nav'), 'Gallery rendered a duplicate breadcrumb');
    const entries = folder('Trips').querySelector('.folder-preview');
    checkFlat(entries);
    assert([...entries.children].map(entry => entry.textContent).join(', ') === 'Plans, Field notes', 'Folder did not list its immediate contents');
    for (const entry of entries.children) checkFlat(entry);
    assert(currentTab() === first && tabCount() === 1 && !content(), 'Opening Gallery showed an extra tab or left the old editor mounted');
    historyButton('Back').click();
    await wait(() => !gallery() && content()?.textContent.includes('Start here'), 'Back from the Gallery root did not return to the prior note');
    historyButton('Forward').click();
    await wait(() => heading() === 'Synthetic Vault', 'Forward did not reopen the Gallery root');
    button().click();
    await wait(() => !gallery(), 'Gallery did not close');
    await wait(() => content()?.textContent.includes('Start here'), 'Closing Gallery did not restore the prior editor');
    assert(currentTab() === first && !historyButton('Forward').disabled, 'Closing Gallery abandoned its tab or its forward history');
    button().click();
    await wait(() => folder('Trips'), 'Gallery did not reopen');
    assert(getComputedStyle(folder('Trips')).transitionDuration === '0s', 'Gallery cards still have hover transitions');
    folder('Trips').click();
    await wait(() => heading() === 'Trips', 'Folder did not open');
    checkNoMotion();
    assert(document.activeElement === gallery().querySelector('h1'), 'Opening a folder did not focus its heading');
    const note = await wait(() => {
      const card = gallery().querySelector('[data-gallery-note="field"]');
      return card?.textContent.includes('Pack water and a map.') && card;
    }, 'Note card did not render its Markdown excerpt');
    assert(note.textContent.includes('Lunch') && !note.textContent.includes('# Lunch'), 'Note card rendered Markdown source instead of an excerpt');
    checkFlat(note.querySelector('.note-preview'));
    up().click();
    await wait(() => heading() === 'Synthetic Vault', 'Up did not restore the parent');
    checkNoMotion();
    assert(document.activeElement === folder('Trips'), 'Up did not restore focus to the folder card');
    folder('Empty').click();
    await wait(() => heading() === 'Empty' && gallery().textContent.includes('This folder is empty'), 'Empty folder had no empty state');
    up().click();
    await wait(() => folder('Trips'), 'Could not leave empty folder');
    folder('Trips').click();
    await wait(() => heading() === 'Trips', 'Could not open folder again');
    folder('Trips/Plans').click();
    await wait(() => heading() === 'Plans', 'Could not open nested folder');
    assert(breadcrumb().querySelector('[aria-current="page"]').textContent === 'Plans', 'Breadcrumb did not show the current Gallery folder');
    const tripsCrumb = [...breadcrumb().querySelectorAll('button')].find(item => item.textContent === 'Trips');
    assert(tripsCrumb, 'Breadcrumb did not include the parent Gallery folder');
    tripsCrumb.click();
    await wait(() => heading() === 'Trips', 'Breadcrumb did not open the parent folder');
    historyButton('Back').click();
    await wait(() => heading() === 'Plans', 'Back did not restore the nested Gallery folder');
    historyButton('Forward').click();
    await wait(() => heading() === 'Trips', 'Forward did not replay the Gallery breadcrumb visit');
    const field = gallery().querySelector('[data-gallery-note="field"]');
    field.click();
    await wait(() => !gallery() && content()?.textContent.includes('Pack'), 'Note did not open in the editor');
    checkNoMotion();
    assert(currentTab() === first && tabCount() === 1, 'Opening a Gallery note should reuse the same tab');
    historyButton('Back').click();
    await wait(() => heading() === 'Trips', 'Back from the note did not restore its Gallery folder');
    historyButton('Forward').click();
    await wait(() => !gallery() && content()?.textContent.includes('Pack'), 'Forward from Gallery did not reopen the note');
    assert(historyButton('Forward').disabled, 'Replaying a visit added another history entry');
    rail().querySelector('[aria-label="New tab"]').click();
    await wait(() => currentTab() !== first && tabCount() === 2, 'Could not open a second tab');
    const second = currentTab();
    button().click();
    await wait(() => heading() === 'Synthetic Vault', 'Second tab did not open its own Gallery');
    historyButton('Back').click();
    await wait(() => !gallery() && document.querySelector('.launcher-frame'), 'Back did not return to the second tab’s launcher');
    historyButton('Forward').click();
    await wait(() => heading() === 'Synthetic Vault', 'Forward did not reopen the second tab’s Gallery');
    folder('Trips').click();
    await wait(() => heading() === 'Trips', 'Second tab did not navigate its Gallery');
    gallery().querySelector('[data-gallery-note="field"]').click();
    await wait(() => content()?.textContent.includes('Pack'), 'Could not open the same note from the second Gallery');
    assert(currentTab() === second && rail().querySelectorAll('[data-tab-id="field"]').length === 2, 'Opening a card jumped to the other tab');
    historyButton('Back').click();
    await wait(() => heading() === 'Trips', 'Second tab did not restore its Gallery');
    folder('Trips/Plans').click();
    await wait(() => heading() === 'Plans', 'Second Gallery did not enter Plans');
    tab(first).click();
    await wait(() => content()?.textContent.includes('Pack'), 'Switching tabs did not restore the first note');
    historyButton('Back').click();
    await wait(() => heading() === 'Trips', 'First tab lost its own Gallery history');
    tab(second).click();
    await wait(() => heading() === 'Plans', 'Second tab lost its own Gallery folder');
    await unmount(app);
    app = mount(Workspace, { target });
    await wait(() => heading() === 'Plans' && currentTab() === second, 'Relaunch did not restore the active Gallery tab');
    tab(first).click();
    await wait(() => heading() === 'Trips' && currentTab() === first, 'Relaunch did not restore the background Gallery tab');
    assert(tabCount() === 2 && historyButton('Back').disabled, 'Relaunch incorrectly restored session history or made a global Gallery tab');
    tab(first).closest('[data-tab-key]').querySelector('.tab-close').click();
    await wait(() => currentTab() === second && heading() === 'Plans' && tabCount() === 1, 'Closing a Gallery tab affected the other tab’s view');
    return { result: 'Gallery previews, shared breadcrumb, animation-free navigation, per-tab history, duplicate views, restore, and close passed' };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key);
    else localStorage.setItem(key, backup);
  }
})
