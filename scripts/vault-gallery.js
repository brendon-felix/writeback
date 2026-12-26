// With Vite running, run once per system appearance: swift scripts/webkit-smoke.swift scripts/vault-gallery.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, getCM, mount, unmount } = await import('/scripts/editor-smoke.ts');
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery', name: 'Arrowhead' };
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const trailTone = dark ? 'dark' : 'light';
  const matchedBlend = dark ? 'screen' : 'multiply';
  const opening = 'Start here. ' + 'This sentence describes what you can see in the map and why it matters. '.repeat(5) + 'End of paragraph.';
  const notes = [
    ['home', 'Home', 'Home.md', '---\ntags: [metadata-tag]\n---\n# Home\n\n#leading-tag\n\n![[Map.svg#invert|640x480]]\n\n' + opening],
    ['field', 'Field notes', 'Trips/Field notes.md', '# Lunch\n\nPack **water** and a map.\n\n![[Trail.svg]]\n\n' + 'Extra detail for an unusually long paragraph. '.repeat(70)],
    ['checklist', 'Checklist', 'Trips/Plans/Checklist.md', [
      'Reward: $x^2$.', '', '| Item | Qty |', '| --- | ---: |', '| Compass | 1 |', '', '$$', 'a=b', '$$', '', '```js', 'const tools = 1;', '```',
    ].join('\n')],
  ].map(([id, title, path, text]) => ({ summary: { id, title, path, group: 'Workspace', modifiedMs: 1 }, text, revision: '1' }));
  mockWindows('main');
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: ['Trips', 'Trips/Plans', 'Empty'], notes: notes.map(row => row.summary) };
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'save_note') {
      const note = notes.find(row => row.summary.id === args.id);
      note.text = args.text;
      note.revision = String(Number(note.revision) + 1);
      note.summary = { ...note.summary, modifiedMs: Number(note.revision) };
      return note;
    }
    if (command === 'read_vault_image' && args.wiki) {
      const map = args.noteId === 'home' && args.path === 'Map.svg';
      const trail = args.noteId === 'field' && args.path === 'Trail.svg';
      if (map || trail) {
        const height = map ? 480 : 32;
        // Match Trail's background to the theme so the mini-image must blend in either appearance.
        const fill = trail && dark ? '#222' : '#eee';
        return new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" width="320" height="${height}"><rect width="320" height="${height}" fill="${fill}"/><circle cx="160" cy="${height / 2}" r="10" fill="teal"/></svg>`).buffer;
      }
    }
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });

  const key = `writeback.layout.1.vault:${vault.root}`;
  const backup = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'home', tabs: ['home'], rail: true, railView: 'tabs' }));
  const target = document.getElementById('app');
  let app = mount(Workspace, { target });
  const rail = () => document.querySelector('.rail-dock');
  const gallery = () => document.querySelector('#vault-gallery:not([inert])');
  const button = () => rail().querySelector('.rail-gallery');
  const currentTab = () => rail().querySelector('.tab-main[aria-current=page]')?.closest('[data-tab-key]').dataset.tabKey;
  const tab = key => rail().querySelector(`[data-tab-key="${key}"] .tab-main`);
  const tabCount = () => rail().querySelectorAll('[data-tab-key]').length;
  const folder = path => gallery()?.querySelector(`[data-gallery-folder="${path}"]`);
  const content = () => document.querySelector('#note-editor .cm-content');
  const parked = () => content()?.closest('[data-wb-caret-parked]');
  const keydown = (key, options = {}, target = content()) => target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const galleryEscape = (options = {}) => keydown('Escape', options, document.activeElement);
  const pane = () => document.querySelector('.note-pane');
  const breadcrumb = () => pane().querySelector('.window-bar nav.breadcrumbs');
  const currentCrumb = () => breadcrumb().querySelector('[aria-current="page"]');
  const location = () => gallery() && currentCrumb()?.textContent;
  const count = () => pane().querySelector('.window-bar > .gallery-count')?.textContent;
  const parentCrumb = () => [...breadcrumb().querySelectorAll('button')].at(-1);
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
  const checkImageBlend = (image, backdrop, expected, inverted, label) => {
    const wrapper = image.parentElement;
    const holder = getComputedStyle(wrapper);
    const style = getComputedStyle(image);
    assert(wrapper.classList.contains('wb-image-appearance') && wrapper.classList.contains('wb-image-invert') === inverted,
      `${label}: missing image appearance wrapper or incorrect inversion`);
    assert(style.mixBlendMode === expected, `${label}: expected ${expected} blending, got ${style.mixBlendMode}`);
    if (expected !== 'normal') {
      assert(holder.isolation === 'isolate' && holder.backgroundColor === getComputedStyle(backdrop).backgroundColor,
        `${label}: the isolated image backdrop should match its card surface`);
      assert(style.filter.includes('brightness('), `${label}: blended background was not normalized`);
    } else {
      assert(holder.isolation === 'auto' && holder.backgroundColor === 'rgba(0, 0, 0, 0)',
        `${label}: an unblended image should not get an isolated backdrop`);
      assert(inverted ? style.filter.startsWith('invert(') && !style.filter.includes('brightness(') : style.filter === 'none',
        `${label}: an unblended image should preserve only explicit inversion`);
    }
  };
  const checkNoMotion = () => {
    assert(!pane().querySelector('.gallery-motion'), 'Gallery created a transition overlay');
    // Cards may brighten and folder stacks spread on hover or focus; navigation itself must not animate.
    assert(!gallery()?.getAnimations({ subtree: true }).some(({ effect }) => !effect.target.closest('.folder-preview') && !effect.target.matches('.gallery-card, .gallery-card > *')), 'Gallery content animated');
  };

  try {
    await wait(() => button() && !button().disabled && content()?.textContent.includes('Start here'), 'Vault did not load');
    const first = currentTab();
    const sharedBreadcrumb = breadcrumb();
    button().click();
    await wait(() => location() === 'Arrowhead', 'Gallery did not open at the vault root');
    assert(breadcrumb() === sharedBreadcrumb && breadcrumb().getAttribute('aria-label') === 'Gallery path', 'Gallery did not reuse the existing breadcrumb');
    assert(breadcrumb().children.length === 1 && currentCrumb().textContent === 'Arrowhead', 'The root breadcrumb should show only the vault name');
    assert(count() === '3 items', 'The root item count was not next to the breadcrumb');
    const frame = gallery();
    const edge = pane().querySelector('.top-edge');
    const bar = breadcrumb().closest('.window-bar');
    const firstCard = folder('Empty');
    assert(Math.abs(frame.getBoundingClientRect().top - edge.getBoundingClientRect().top) < 1,
      'Gallery scroll surface does not reach the shared top edge');
    assert(firstCard.getBoundingClientRect().top >= edge.getBoundingClientRect().bottom,
      'Initial cards should start below the shared fade');
    frame.style.maxHeight = '100px';
    bar.dispatchEvent(new WheelEvent('wheel', { deltaY: 62, bubbles: true, cancelable: true }));
    assert(frame.scrollTop > 0 && firstCard.getBoundingClientRect().top < bar.getBoundingClientRect().bottom,
      'Wheeling over the breadcrumb should scroll cards beneath the header');
    frame.scrollTop = 0;
    frame.style.removeProperty('max-height');
    const grid = () => gallery().querySelector('.gallery-grid');
    const columns = () => Number(grid().dataset.columns);
    const homeCard = () => gallery().querySelector('[data-gallery-note="home"]');
    const checkCardGeometry = expected => {
      const note = homeCard().getBoundingClientRect();
      const folderCard = folder('Trips').getBoundingClientRect();
      assert(Math.abs(note.width - expected) < 1 && Math.abs(folderCard.width - expected) < 1,
        `Expected note and folder cards to flex to ${expected}px`);
    };
    for (const [width, tracks] of [[190, 1], [500, 2], [560, 2], [740, 3], [560, 2]]) {
      grid().style.width = `${width}px`;
      await wait(() => columns() === tracks && Math.abs(homeCard().getBoundingClientRect().width - (width - (tracks - 1) * 14) / tracks) < 1,
        `Gallery should use ${tracks} flexible columns at ${width}px`);
      checkCardGeometry((width - (tracks - 1) * 14) / tracks);
    }
    await wait(() => {
      const empty = folder('Empty').getBoundingClientRect(), trips = folder('Trips').getBoundingClientRect();
      const home = homeCard().getBoundingClientRect();
      return trips.height > empty.height && Math.abs(home.left - empty.left) < 1 && Math.abs(home.top - empty.bottom - 14) < 1 && home.top < trips.bottom;
    }, 'Cards did not stack under the shorter column with independent heights');
    rail().querySelector('.rail-settings:not(.rail-vault)').click();
    const settings = await wait(() => document.querySelector('.workspace-settings[open]'), 'Settings did not open');
    settings.querySelector('#settings-tab-appearance').click();
    const size = await wait(() => settings.querySelector('#settings-gallery-size'), 'Gallery size control was missing');
    assert(size.value === 'medium' && size.options.length === 4, 'Expected four presets with Medium selected');
    for (const [preset, width, tracks] of [['small', 680, 3], ['large', 560, 2], ['extra-large', 560, 1]]) {
      grid().style.width = `${width}px`;
      size.value = preset;
      size.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(() => columns() === tracks && Math.abs(homeCard().getBoundingClientRect().width - (width - (tracks - 1) * 14) / tracks) < 1,
        `Cards did not resize for ${preset}`);
      checkCardGeometry((width - (tracks - 1) * 14) / tracks);
    }
    grid().style.removeProperty('width');
    settings.querySelector('[aria-label="Close settings"]').click();
    assert(!gallery().querySelector('header, h1, nav, .gallery-count'), 'The scroll surface still rendered a header');
    const homePreview = await wait(() => {
      const preview = gallery().querySelector('[data-gallery-note="home"] .note-preview');
      return preview?.textContent.includes('Start here') && preview;
    }, 'Home card did not render its excerpt');
    const img = await wait(() => {
      const image = homePreview.querySelector('img');
      return image?.dataset.imageBackground === 'light' && image;
    }, 'The gallery did not detect the light background of the vault image');
    checkImageBlend(img, homeCard(), dark ? matchedBlend : 'normal', true, 'Inverted note card image');
    const imageBox = img.getBoundingClientRect();
    const imageStyle = getComputedStyle(img);
    assert(Math.abs(imageBox.width - homePreview.clientWidth) <= 1 && Math.abs(imageBox.height - 160) <= 1 &&
      imageBox.height < imageBox.width * img.naturalHeight / img.naturalWidth &&
      imageStyle.objectFit === 'contain' && imageStyle.objectPosition === '0% 50%',
      'Tall images embedded in notes should fit uncropped and align left at the preview height limit');
    assert(homePreview.textContent.trim() === opening, 'The excerpt lost part of the opening paragraph or showed hidden metadata');
    const paragraph = homePreview.querySelector('[data-preview-prose]');
    assert(paragraph.getBoundingClientRect().bottom <= homePreview.getBoundingClientRect().bottom + 1 && getComputedStyle(homePreview).maskImage === 'none',
      'The opening paragraph should fit completely beneath the image with no fade');
    const entries = folder('Trips').querySelector('.folder-preview');
    const miniImage = await wait(() => {
      const image = entries.querySelector('.mini-image img');
      return image?.dataset.imageBackground === trailTone && image;
    }, `The folder mini-image did not detect its ${trailTone} background`);
    checkImageBlend(miniImage, miniImage.closest('.folder-entry'), matchedBlend, false, 'Folder mini-image');
    assert(getComputedStyle(entries).maskImage === 'none', 'The note preview fade also affected folders');
    assert(folder('Trips').querySelector('.folder-meta').textContent === '1 note · 1 subfolder' &&
      entries.querySelector('.folder-note-title')?.textContent === 'Field notes', 'Folder did not summarize its immediate contents');
    assert(currentTab() === first && tabCount() === 1 && !content(), 'Opening Gallery showed an extra tab or left the old editor mounted');
    homeCard().click();
    await wait(() => parked() && document.activeElement === content(), 'Gallery opened with an active caret');
    assert(frame.inert && getComputedStyle(frame).visibility === 'hidden' && frame.isConnected, 'Gallery was not kept mounted and non-interactive');
    keydown('Escape', { repeat: true });
    await new Promise(resolve => requestAnimationFrame(resolve));
    assert(parked() && !gallery(), 'A held Escape should not return to Gallery');
    keydown('Escape');
    await wait(() => location() === 'Arrowhead', 'Escape did not return to Gallery from an untouched note');
    assert(document.activeElement === homeCard(), 'Escape did not restore focus to the root Gallery note card');
    assert(gallery() === frame && homeCard().querySelector('img') === img, 'Returning reloaded the rendered image preview');
    historyButton('Back').click();
    await wait(() => !gallery() && content()?.textContent.includes('Start here'), 'Back from the Gallery root did not return to the prior note');
    historyButton('Forward').click();
    await wait(() => location() === 'Arrowhead', 'Forward did not reopen the Gallery root');
    button().click();
    await wait(() => !gallery(), 'Gallery did not close');
    await wait(() => content()?.textContent.includes('Start here'), 'Closing Gallery did not restore the prior editor');
    assert(currentTab() === first && !historyButton('Forward').disabled, 'Closing Gallery abandoned its tab or its forward history');
    button().click();
    await wait(() => folder('Trips'), 'Gallery did not reopen');
    assert(getComputedStyle(folder('Trips')).transitionProperty.split(', ').every(name => ['all', 'none', 'border-color', 'box-shadow'].includes(name)) &&
      (getComputedStyle(folder('Trips')).transitionProperty !== 'all' || getComputedStyle(folder('Trips')).transitionDuration === '0s'),
      'Gallery cards should only fade their edges, never animate position or size');
    folder('Trips').click();
    await wait(() => location() === 'Trips', 'Folder did not open');
    checkNoMotion();
    assert(document.activeElement === currentCrumb(), 'Opening a folder did not focus its current breadcrumb');
    assert(count() === '2 items', 'Entering Trips did not update the item count');
    const note = await wait(() => {
      const card = gallery().querySelector('[data-gallery-note="field"]');
      return card?.textContent.includes('Pack water and a map.') && card;
    }, 'Note card did not render its Markdown excerpt');
    assert(note.textContent.includes('Lunch') && !note.textContent.includes('# Lunch'), 'Note card rendered Markdown source instead of an excerpt');
    const notePreview = note.querySelector('.note-preview');
    const trailImage = await wait(() => {
      const image = notePreview.querySelector('.gallery-image');
      return image?.dataset.imageBackground === trailTone && image;
    }, `The note card did not detect the ${trailTone} trail image background`);
    checkImageBlend(trailImage, note, matchedBlend, false, 'Plain note card image');
    checkFlat(notePreview);
    await wait(() => notePreview.hasAttribute('data-preview-fade'), 'An unusually long paragraph did not get a fallback fade');
    const clip = notePreview.getBoundingClientRect().bottom;
    const lastBlock = notePreview.querySelector('.note-preview-content').lastElementChild;
    const range = document.createRange(); range.selectNodeContents(lastBlock);
    const rows = [...range.getClientRects()];
    assert(notePreview.clientHeight <= 380 && rows.some(rect => Math.abs(rect.bottom - clip) < 1)
      && rows.every(rect => rect.top >= clip - 1 || rect.bottom <= clip + 1), 'The fallback should clip at a full wrapped line within the height limit');
    parentCrumb().click();
    await wait(() => location() === 'Arrowhead', 'Up did not restore the parent');
    checkNoMotion();
    assert(document.activeElement === folder('Trips'), 'The parent breadcrumb did not restore focus to the folder card');
    folder('Empty').click();
    await wait(() => location() === 'Empty' && gallery().textContent.includes('This folder is empty'), 'Empty folder had no empty state');
    assert(count() === '0 items', 'Empty folder did not show a zero item count');
    parentCrumb().click();
    await wait(() => folder('Trips'), 'Could not leave empty folder');
    folder('Trips').click();
    await wait(() => location() === 'Trips', 'Could not open folder again');
    folder('Trips/Plans').click();
    await wait(() => location() === 'Plans', 'Could not open nested folder');
    assert(count() === '1 item', 'The count did not use the singular label for one item');
    const rich = await wait(() => {
      const preview = gallery().querySelector('[data-gallery-note="checklist"] .note-preview');
      return preview?.querySelector('.gallery-code .wb-code-keyword') && preview;
    }, 'The gallery did not highlight the JavaScript code');
    assert([...rich.querySelectorAll('.gallery-cell')].map(cell => cell.textContent).join(', ') === 'Item, Qty, Compass, 1',
      'The gallery did not show table cells');
    assert(rich.querySelectorAll('.katex').length === 2 && rich.querySelector('.gallery-math .katex-display'),
      'The gallery did not render both inline and display LaTeX');
    assert(rich.querySelector('.gallery-code').textContent === 'const tools = 1;', 'The highlighted code text changed');
    const tripsCrumb = [...breadcrumb().querySelectorAll('button')].find(item => item.textContent === 'Trips');
    assert(tripsCrumb, 'Breadcrumb did not include the parent Gallery folder');
    tripsCrumb.click();
    await wait(() => location() === 'Trips', 'Breadcrumb did not open the parent folder');
    historyButton('Back').click();
    await wait(() => location() === 'Plans', 'Back did not restore the nested Gallery folder');
    historyButton('Forward').click();
    await wait(() => location() === 'Trips', 'Forward did not replay the Gallery breadcrumb visit');
    const tripsFrame = gallery();
    const childFolder = folder('Trips/Plans');
    const field = gallery().querySelector('[data-gallery-note="field"]');
    tripsFrame.style.maxHeight = '175px';
    tripsFrame.scrollTop = 90;
    const savedScroll = tripsFrame.scrollTop;
    assert(savedScroll > 0, 'Gallery did not scroll for the return test');
    field.focus({ preventScroll: true });
    assert(document.activeElement === field, 'Could not focus the note card before opening it');
    field.click();
    await wait(() => !gallery() && parked() && content()?.textContent.includes('Pack'), 'Note did not open with its caret parked');
    checkNoMotion();
    assert(currentTab() === first && tabCount() === 1, 'Opening a Gallery note should reuse the same tab');
    keydown('i');
    const view = EditorView.findFromDOM(content());
    assert(!parked() && getCM(view)?.state.vim?.insertMode, 'Editing did not restore the caret in Vim Insert');
    const map = view.state.doc.toString().indexOf('map.');
    view.dispatch({ changes: { from: map, to: map + 3, insert: 'bag' } });
    keydown('Escape');
    await new Promise(resolve => requestAnimationFrame(resolve));
    assert(!getCM(view)?.state.vim?.insertMode && !parked() && !gallery(), 'First Escape should exit Vim Insert without parking or navigating');
    keydown('Escape');
    await wait(() => parked() && !gallery(), 'Second Escape should park the Normal-mode caret without navigating');
    keydown('Escape');
    await wait(() => location() === 'Trips', 'Third Escape did not return to Gallery');
    assert(document.activeElement === field, 'Escape did not restore focus to the note card that was opened');
    assert(gallery() === tripsFrame && folder('Trips/Plans') === childFolder && tripsFrame.scrollTop === savedScroll,
      `Returning after an edit did not preserve the gallery render and scroll (${gallery() === tripsFrame}, ${folder('Trips/Plans') === childFolder}, ${tripsFrame.scrollTop} vs ${savedScroll})`);
    await wait(() => field.textContent.includes('Pack water and a bag.'), 'The saved edit did not refresh its existing card');
    assert(tripsFrame.scrollTop === savedScroll, 'Refreshing the edited card moved the gallery scroll position');
    tripsFrame.style.removeProperty('max-height');
    historyButton('Forward').click();
    await wait(() => !gallery() && content()?.textContent.includes('Pack'), 'Forward from Gallery did not reopen the note');
    assert(historyButton('Forward').disabled, 'Replaying a visit added another history entry');
    rail().querySelector('[aria-label="New tab"]').click();
    await wait(() => currentTab() !== first && tabCount() === 2, 'Could not open a second tab');
    const second = currentTab();
    button().click();
    await wait(() => location() === 'Arrowhead', 'Second tab did not open its own Gallery');
    historyButton('Back').click();
    await wait(() => !gallery() && document.querySelector('.launcher-frame'), 'Back did not return to the second tab’s launcher');
    historyButton('Forward').click();
    await wait(() => location() === 'Arrowhead', 'Forward did not reopen the second tab’s Gallery');
    folder('Trips').click();
    await wait(() => location() === 'Trips', 'Second tab did not navigate its Gallery');
    gallery().querySelector('[data-gallery-note="field"]').click();
    await wait(() => parked() && document.activeElement === content() && content().textContent.includes('Pack'), 'Could not open the same note from the second Gallery');
    assert(currentTab() === second && rail().querySelectorAll('[data-tab-id="field"]').length === 2, 'Opening a card jumped to the other tab');
    keydown('Escape');
    await wait(() => location() === 'Trips', 'First Escape did not return the parked note to its Gallery folder');
    galleryEscape({ repeat: true });
    assert(location() === 'Trips', 'Holding Escape should not leave the Gallery folder');
    galleryEscape();
    await wait(() => location() === 'Arrowhead', 'Second Escape did not return the Gallery to its parent folder');
    assert(document.activeElement === folder('Trips'), 'Escape did not restore focus to the folder card');
    galleryEscape();
    assert(location() === 'Arrowhead', 'Escape at the Gallery root should not return to the launcher');
    historyButton('Forward').click();
    await wait(() => location() === 'Trips', 'Forward did not replay the Gallery folder after Escape');
    folder('Trips/Plans').click();
    await wait(() => location() === 'Plans', 'Second Gallery did not enter Plans');
    tab(first).click();
    await wait(() => content()?.textContent.includes('Pack'), 'Switching tabs did not restore the first note');
    historyButton('Back').click();
    await wait(() => location() === 'Trips', 'First tab lost its own Gallery history');
    tab(second).click();
    await wait(() => location() === 'Plans', 'Second tab lost its own Gallery folder');
    await unmount(app);
    app = mount(Workspace, { target });
    await wait(() => location() === 'Plans' && currentTab() === second, 'Relaunch did not restore the active Gallery tab');
    grid().style.width = '560px';
    await wait(() => columns() === 1 && Math.abs(grid().firstElementChild.getBoundingClientRect().width - 560) < 1, 'Gallery size did not survive relaunch');
    grid().style.removeProperty('width');
    tab(first).click();
    await wait(() => location() === 'Trips' && currentTab() === first, 'Relaunch did not restore the background Gallery tab');
    assert(tabCount() === 2 && historyButton('Back').disabled, 'Relaunch incorrectly restored session history or made a global Gallery tab');
    galleryEscape();
    assert(location() === 'Trips', 'Escape should not leave a restored folder without parent history');
    rail().querySelector('[aria-controls="rail-dock-files"]').click();
    const treeRow = await wait(() => rail().querySelector('.vault-tree [data-tree-path="Trips/Field notes.md"]'), 'File tree note was missing');
    treeRow.click();
    await wait(() => parked() && document.activeElement === content(), 'File tree opened with an active caret');
    keydown('Escape');
    await new Promise(resolve => requestAnimationFrame(resolve));
    assert(!gallery() && parked(), 'Escape should not act as Back from a file tree note');
    tab(first).closest('[data-tab-key]').querySelector('.tab-close').click();
    await wait(() => currentTab() === second && location() === 'Plans' && tabCount() === 1, 'Closing a Gallery tab affected the other tab’s view');
    return { result: 'Gallery previews, parked opening, Escape to note and folder origins with restored focus, scroll, and per-tab history passed' };
  } finally {
    await unmount(app);
    if (backup === null) localStorage.removeItem(key);
    else localStorage.setItem(key, backup);
  }
})
