// With Vite running, run against /scripts/webkit-fixture.html (mock IPC).
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery callouts', name: 'Gallery callouts' };
  const texts = {
    Callouts: 'Intro\n\n> [!warning]+ Check the **backup** first\n> Body text with `code` and a [[Link]].\n>\n> - [x] Copied\n> - [ ] Verified\n\n> [!tip]- Folded away\n> Hidden body\n\n> [!info]\n\n> Plain quote',
    Nested: '> [!question] Can callouts be nested?\n> Outer text\n>\n> > [!success] Yes\n> > Inner text\n>\n> Outer again',
    Blocks: '> [!example] Rich content\n> Before\n>\n> ```js\n> const answer = 42;\n> ```\n>\n> | A | B |\n> | - | - |\n> | 1 | 2 |\n>\n> $$x^2$$',
    Long: `> [!note] Long\n${Array.from({ length: 40 }, (_, i) => `> Line ${i + 1} of the callout`).join('\n')}`,
    Html: '<h2 align="center">HTML title</h2>\n\nSome <span style="color: red">red</span>, <kbd>Ctrl</kbd> and H<sub>2</sub>O<br>next line\n\n<details open><summary>More</summary><p>Inside <a href="https://example.com">a link</a></p></details>\n\n> [!tip] Tip\n> <table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>\n\n<script>window.galleryScript = true</script><img src="x" onerror="window.galleryScript = true">',
    'Folder/Mini': '> [!danger] Careful\n> Mini body\n\nAfter',
  };
  const notes = Object.entries(texts).map(([path, text], i) => ({ summary: { id: path, title: path.split('/').at(-1), path: `${path}.md`, group: 'Workspace', modifiedMs: 9 - i }, text, revision: '1' }));
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: ['Folder'], notes: notes.map(note => note.summary) };
    if (command === 'read_note') return notes.find(note => note.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  localStorage.setItem(key, JSON.stringify({ active: 'Callouts', tabs: ['Callouts'], modal: false, live: true }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 180; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (ok, message) => { if (!ok) throw new Error(message); };
  const card = id => document.querySelector(`[data-gallery-note="${id}"] .note-preview-content`);
  const look = head => {
    const style = getComputedStyle(head);
    return [head.dataset.callout, style.color, style.backgroundColor, style.fontWeight, style.borderTopLeftRadius, head.querySelector('.wb-callout-icon path').getAttribute('d')].join('|');
  };
  try {
    const live = await wait(() => { const heads = [...document.querySelectorAll('#note-editor .wb-callout-head')]; return heads.length === 3 && heads.map(look); }, 'Missing Live Preview callouts');
    (await wait(() => document.querySelector('.rail-gallery:not([disabled])'), 'Missing Gallery entry')).click();
    const preview = await wait(() => card('Callouts'), 'Missing callout card');
    const heads = [...preview.querySelectorAll('.wb-callout-head')];
    assert(JSON.stringify(heads.map(look)) === JSON.stringify(live), `Styles differ from Live Preview: ${heads.map(look)} / ${live}`);
    assert(!/\[!|Hidden body/.test(preview.textContent) && preview.querySelector('.quote')?.textContent.trim() === 'Plain quote', 'Wrong callout text');
    assert(preview.querySelectorAll('.wb-callout .wb-task-box').length === 2 && !preview.querySelector('button'), 'Wrong callout contents');
    await wait(() => card('Nested') && card('Blocks')?.querySelector('.katex') && card('Long'), 'Missing cards');
    for (const id of ['Callouts', 'Nested', 'Blocks']) {
      const slices = [...card(id).children];
      slices.forEach((slice, i) => {
        if (!i || !slice.classList.contains('wb-callout') || slice.classList.contains('callout-start')) return;
        assert(Math.abs(slice.getBoundingClientRect().top - slices[i - 1].getBoundingClientRect().bottom) < 1, `${id} has a gap inside a callout`);
      });
    }
    await wait(() => card('Long').parentElement.hasAttribute('data-preview-fade'), 'A cut-off callout should fade');
    const html = await wait(() => card('Html'), 'Missing HTML card');
    assert(html.querySelector('h2') && getComputedStyle(html.querySelector('[style]')).color === 'rgb(255, 0, 0)' && html.querySelector('sub') && html.querySelector('br') && html.querySelector('details[open] p') && html.querySelector('.wb-callout table'), 'HTML was not rendered');
    assert(!/[<>]/.test(html.textContent) && !window.galleryScript && !html.querySelector('script, img, [data-web-link], [tabindex]'), 'HTML was not made safe');
    const summary = html.querySelector('summary').getBoundingClientRect();
    const hit = document.elementFromPoint(summary.left + 5, summary.top + 5);
    assert(hit?.closest('[data-gallery-note="Html"]') && !hit.closest('summary'), 'HTML controls should not take card clicks');
    await wait(() => document.querySelector('.mini-callout-head')?.textContent === 'Careful', 'Folder preview lost its callout');
    return { matchesLivePreview: true, nested: true, blocks: true, longFades: true, folderPreview: true, html: true };
  } finally { await unmount(app); localStorage.removeItem(key); }
})
