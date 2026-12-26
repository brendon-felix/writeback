// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-folders.js
async (page) => page.evaluate(async () => {
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: VaultGallery } = await import('/src/VaultGallery.svelte');
  await import('/src/styles.css');
  const note = (title, modifiedMs, parent) => ({
    id: `${parent}/${title}.md`, title, modifiedMs, path: `${parent}/${title}.md`, group: 'Workspace',
  });
  const projects = {
    path: 'Projects', folders: [{ path: 'Projects/Archive', folders: [], notes: [note('Archived', 99, 'Projects/Archive')] }],
    notes: ['Alpha', 'Budget', 'Notes', 'Roadmap', 'Draft', 'Brief', 'Launch'].map((title, i) => note(title, i + 1, 'Projects')),
  };
  const folder = { path: '', notes: [], folders: [
    { path: 'Empty', folders: [], notes: [] }, projects,
    { path: 'Three', folders: [], notes: Array.from({ length: 3 }, (_, i) => note(`Note ${i + 1}`, i + 1, 'Three')) },
    { path: 'Reference', folders: [{ path: 'Reference/Old', folders: [], notes: [note('Old note', 100, 'Reference/Old')] }], notes: [] },
    { path: 'Mixed', folders: [
      { path: 'Mixed/Mixed one', folders: [{ path: 'Mixed/Mixed one/Deep', folders: [], notes: [] }], notes: [note('Inner', 1, 'Mixed/Mixed one')] },
      { path: 'Mixed/Mixed two', folders: [], notes: [] },
    ], notes: [note('Loose', 1, 'Mixed')] },
    { path: 'Deep', folders: [], notes: Array.from({ length: 40 }, (_, i) => note(`Page ${i + 1}`, i + 1, 'Deep')) },
    { path: 'Huge', folders: [], notes: Array.from({ length: 2000 }, (_, i) => note(`Leaf ${i + 1}`, i + 1, 'Huge')) },
    { path: 'Many', folders: Array.from({ length: 8 }, (_, i) => ({ path: `Many/Sub ${i + 1}`, folders: [], notes: [] })), notes: [] },
  ] };
  const target = document.getElementById('app');
  // A real pointer resting over the test window would spread a card mid-check.
  target.style.pointerEvents = 'none';
  let opened;
  const app = mount(VaultGallery, { target, props: {
    folder, cardSize: 'medium', onFolder: path => { opened = path; }, busy: false,
    readPreview: async id => `Opening excerpt for ${id.split('/').pop().replace('.md', '')}.`,
  } });
  const card = path => target.querySelector(`[data-gallery-folder="${path}"]`);
  const meta = path => card(path).querySelector('.folder-meta').textContent;
  const titles = path => Array.from(card(path).querySelectorAll('.folder-note-title'), title => title.textContent).join(',');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  try {
    assert(meta('Projects') === '7 notes · 1 subfolder', 'Folder counts should cover its immediate children');
    assert(titles('Projects') === 'Launch,Brief,Draft,Roadmap', 'Preview should show only the newest direct notes, newest first');
    const projectCard = card('Projects');
    const preview = projectCard.querySelector('.folder-preview');
    const surface = getComputedStyle(projectCard);
    const icon = getComputedStyle(projectCard.querySelector('.folder-icon'));
    assert(surface.backgroundImage === 'none' && icon.borderTopWidth === '0px' && icon.backgroundColor === 'rgba(0, 0, 0, 0)',
      'Folder card should be flat with a transparent, borderless icon');
    const entries = [...preview.querySelectorAll('.folder-entry')];
    const [front] = entries;
    for (let i = 0; i < 120 && !front.querySelector('.mini-line'); i++) await new Promise(resolve => requestAnimationFrame(resolve));
    assert(front.querySelector('.mini-line')?.textContent === 'Opening excerpt for Launch.', 'Newest file should show a real note excerpt');
    const settle = async () => {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await Promise.all(target.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {})));
    };
    const rises = () => entries.slice(1).map((far, i) => entries[i].getBoundingClientRect().top - far.getBoundingClientRect().top);
    await settle();
    const restHeight = projectCard.offsetHeight, rest = rises();
    assert(rest.every(rise => rise > 1 && rise < 10), 'Resting items should be bunched, with names behind covered');
    assert([...target.querySelectorAll('.nested-item')].every(item => item.getBoundingClientRect().top >=
      item.closest('.subfolder-entry').querySelector('.subfolder-face').getBoundingClientRect().top - 1), 'Resting subfolders should hide their contents');
    for (const view of target.querySelectorAll('.folder-preview')) {
      const box = view.getBoundingClientRect();
      assert([...view.querySelectorAll('.folder-entry')].every(item => {
        const rect = item.getBoundingClientRect();
        return rect.top >= box.top && rect.bottom <= box.bottom;
      }), 'Resting items should not be clipped');
    }
    // Keyboard focus spreads a card exactly like hover, which page scripts cannot trigger.
    // An unfocused test window never matches :focus-visible, so let a class stand in for it there.
    const focused = document.hasFocus();
    if (!focused) {
      let patched = 0;
      for (const sheet of document.styleSheets) for (const rule of sheet.cssRules) {
        if (!rule.selectorText?.includes('.folder-card') || !rule.selectorText.includes(':focus-visible')) continue;
        rule.selectorText = rule.selectorText.replaceAll(':focus-visible', ':focus-visible, .test-spread');
        assert(rule.selectorText.includes('.test-spread'), 'Could not simulate focus');
        patched++;
      }
      assert(patched, 'No folder spread styles were found');
    }
    const spread = next => {
      target.querySelector('.test-spread')?.classList.remove('test-spread');
      if (!next) { document.activeElement.blur(); return; }
      next.focus();
      if (focused) assert(next.matches(':focus-visible'), 'The folder card did not take visible focus');
      else next.classList.add('test-spread');
    };
    spread(projectCard);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      await new Promise(resolve => requestAnimationFrame(resolve));
      assert(preview.getAnimations({ subtree: true }).length > 0, 'Spreading should animate');
    }
    await settle();
    assert(projectCard.offsetHeight === restHeight && rises().every((rise, i) => rise > rest[i] * 2), 'Items should spread without resizing the card');
    for (let i = 1; i < entries.length; i++) {
      const [near, far] = [entries[i - 1], entries[i]];
      const a = near.getBoundingClientRect(), b = far.getBoundingClientRect();
      assert(b.top < a.top && b.width < a.width && Math.abs((a.left + a.right) - (b.left + b.right)) < 2,
        'Each item should recede straight behind the previous one and rise above it');
      const title = far.querySelector('.folder-note-title').getBoundingClientRect();
      assert(a.top >= title.top + title.height * .7, 'Titles behind should stay readable above the item in front');
    }
    for (const path of ['Projects', 'Three', 'Reference', 'Mixed', 'Many', 'Deep', 'Huge']) {
      spread(card(path));
      await settle();
      const view = card(path).querySelector('.folder-preview'), box = view.getBoundingClientRect();
      assert([...view.querySelectorAll('.folder-entry')].every(item => {
        const rect = item.getBoundingClientRect();
        return rect.top >= box.top && rect.bottom <= box.bottom && rect.left >= box.left && rect.right <= box.right;
      }), `${path} items should fit inside the preview`);
      assert([...view.querySelectorAll('.nested-item')].every(item => item.getBoundingClientRect().top <
        item.closest('.subfolder-entry').querySelector('.subfolder-face').getBoundingClientRect().top - 5), `${path} should reveal items inside its subfolders`);
      const layers = [...view.querySelectorAll('.folder-entry')];
      assert(layers.slice(1).every((far, i) => {
        const title = far.querySelector('.folder-note-title').getBoundingClientRect();
        return layers[i].getBoundingClientRect().top >= title.top + title.height * .7;
      }), `${path} names should all be readable when spread`);
    }
    spread();
    await settle();
    assert(rises().every((rise, i) => Math.abs(rise - rest[i]) < .5), 'Items should bunch together again');
    const depths = ['Reference', 'Three', 'Projects', 'Many', 'Deep', 'Huge'].map(path => card(path).querySelectorAll('.folder-entry').length);
    assert(depths.join(',') === '1,3,4,4,6,8', `Depth should follow the log of the item count, up to a limit: ${depths}`);
    assert(preview.getAttribute('aria-hidden') === 'true' && !preview.querySelector('button, a, [tabindex]'), 'Miniatures should be decorative, not separate controls');
    assert([surface.paddingLeft, surface.paddingRight, surface.paddingBottom].every(padding => parseFloat(padding) <= 10),
      'Folder preview should sit close to the side and bottom edges');
    assert(meta('Empty') === 'Empty folder' && !titles('Empty'), 'Empty folders should have no note preview');
    assert(meta('Reference') === '1 subfolder' && titles('Reference') === 'Old' && card('Reference').querySelector('.subfolder-entry .subfolder-face'),
      'Subfolder-only cards should show the subfolder as a folder');
    const nested = path => [...card(path).querySelectorAll('.subfolder-entry')].map(entry => [...entry.querySelectorAll('.nested-item')].map(item => item.textContent.trim()).join(','));
    assert(nested('Reference')[0] === 'Opening excerpt for Old note.' && nested('Mixed').join('|') === 'Opening excerpt for Inner.,|' && nested('Many').every(text => !text),
      `Subfolders should show a little content from their files, without titles, and nothing when empty: ${nested('Mixed').join('|')}`);
    const [inner, deep] = [...card('Mixed').querySelectorAll('.nested-item')].map(item => item.getBoundingClientRect());
    assert(deep.left < inner.right && deep.right > inner.right, 'Nested cards should overlap');
    assert([...target.querySelectorAll('.nested-item')].every(item => item.getBoundingClientRect().right <=
      item.closest('.subfolder-entry').querySelector('.subfolder-face').getBoundingClientRect().right), 'Nested items should stay within their subfolder');
    assert(card('Mixed').querySelectorAll('.nested-folder').length === 1, 'Nested folders should look different from nested files');
    assert(titles('Mixed') === 'Loose,Mixed one,Mixed two',
      'Subfolders should follow files in a mixed preview');
    assert(projects.notes[0].title === 'Alpha', 'Folder preview sorting should not change the underlying order');
    card('Projects').querySelector('.folder-note-title').click();
    assert(opened === 'Projects', 'The preview should still open the folder as a whole');
    return { recentNoteOrder: true, subfolders: true, stackedExcerpts: true, directCounts: true, opensFolder: true };
  } finally { await unmount(app); }
})
