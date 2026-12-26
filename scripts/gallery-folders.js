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
    { path: 'Many', folders: Array.from({ length: 8 }, (_, i) => ({ path: `Many/Sub ${i + 1}`, folders: [], notes: [] })), notes: [] },
  ] };
  const target = document.getElementById('app');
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
    assert(titles('Projects') === 'Launch,Brief,Draft', 'Preview should show only the three newest direct notes, newest first');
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
    for (let i = 1; i < entries.length; i++) {
      const [near, far] = [entries[i - 1], entries[i]];
      const a = near.getBoundingClientRect(), b = far.getBoundingClientRect();
      assert(a.left < b.left && b.left < a.right && a.right < b.right && a.width > b.width && a.height > b.height &&
        Number(getComputedStyle(near).zIndex) > Number(getComputedStyle(far).zIndex),
        'Each preview should be smaller and sit behind and to the right of the previous one');
    }
    const boxes = entries.map(entry => entry.getBoundingClientRect());
    assert(boxes.every(box => box.height > box.width), 'File previews should be portrait');
    assert(boxes.slice(1).every((box, i) => box.right - boxes[i].right > box.width / 2), 'More than half of each item behind should stay visible');
    assert(card('Many').querySelectorAll('.folder-paper').length === 0 && card('Reference').querySelectorAll('.folder-paper').length === 1 &&
      card('Mixed').querySelectorAll('.folder-paper').length === 2, 'Only subfolders with contents should hold papers');
    assert(entries.every(entry => getComputedStyle(entry).rotate === 'none'), 'The stack should have straight cards');
    assert(getComputedStyle(preview).maskImage.includes('linear-gradient'), 'Folders with additional files should fade at the end of the stack');
    const exact = card('Three').querySelector('.folder-preview');
    assert(exact.querySelectorAll('.folder-entry').length === 3 && getComputedStyle(exact).maskImage === 'none',
      'Three files should fill the stack without a fade');
    assert(preview.getAttribute('aria-hidden') === 'true' && !preview.querySelector('button, a, [tabindex]'), 'Miniatures should be decorative, not separate controls');
    assert([surface.paddingLeft, surface.paddingRight, surface.paddingBottom].every(padding => parseFloat(padding) <= 10),
      'Folder preview should sit close to the side and bottom edges');
    assert(meta('Empty') === 'Empty folder' && !titles('Empty'), 'Empty folders should have no note preview');
    assert(meta('Reference') === '1 subfolder' && titles('Reference') === 'Old' && card('Reference').querySelector('.subfolder-entry .folder-front'),
      'Subfolder-only cards should show the subfolder as a folder');
    assert(titles('Mixed') === 'Loose,Mixed one,Mixed two',
      'Subfolders should follow files in a mixed preview');
    assert(getComputedStyle(card('Mixed').querySelector('.folder-preview')).maskImage === 'none', 'A complete mixed stack should not fade');
    const many = card('Many').querySelector('.folder-preview');
    assert(many.querySelectorAll('.subfolder-entry').length === 3 && getComputedStyle(many).maskImage.includes('linear-gradient'),
      'A folder with more than three subfolders should show three and fade');
    assert(projects.notes[0].title === 'Alpha', 'Folder preview sorting should not change the underlying order');
    card('Projects').querySelector('.folder-note-title').click();
    assert(opened === 'Projects', 'The preview should still open the folder as a whole');
    return { recentNoteOrder: true, subfolders: true, stackedExcerpts: true, directCounts: true, opensFolder: true };
  } finally { await unmount(app); }
})
