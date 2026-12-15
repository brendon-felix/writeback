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
    notes: [note('Alpha', 1, 'Projects'), note('Brief', 3, 'Projects'), note('Draft', 2, 'Projects'), note('Launch', 4, 'Projects')],
  };
  const folder = { path: '', notes: [], folders: [
    { path: 'Empty', folders: [], notes: [] }, projects,
    { path: 'Reference', folders: [{ path: 'Reference/Old', folders: [], notes: [note('Old note', 100, 'Reference/Old')] }], notes: [] },
  ] };
  const target = document.getElementById('app');
  let opened;
  const app = mount(VaultGallery, { target, props: {
    folder, cardSize: 'medium', onFolder: path => { opened = path; }, busy: false,
  } });
  const card = path => target.querySelector(`[data-gallery-folder="${path}"]`);
  const meta = path => card(path).querySelector('.folder-meta').textContent;
  const titles = path => Array.from(card(path).querySelectorAll('.folder-note-title'), title => title.textContent).join(',');
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  try {
    assert(meta('Projects') === '4 notes · 1 subfolder', 'Folder counts should cover its immediate children');
    assert(titles('Projects') === 'Launch,Brief,Draft', 'Preview should show only the three newest direct notes, newest first');
    assert(meta('Empty') === 'Empty folder' && !titles('Empty'), 'Empty folders should have no note preview');
    assert(meta('Reference') === '1 subfolder' && !titles('Reference'), 'Subfolder-only cards should not preview nested notes');
    assert(projects.notes[0].title === 'Alpha', 'Folder preview sorting should not change the underlying order');
    card('Projects').querySelector('.folder-note-title').click();
    assert(opened === 'Projects', 'The preview should still open the folder as a whole');
    return { recentNoteOrder: true, directCounts: true, opensFolder: true };
  } finally { await unmount(app); }
})
