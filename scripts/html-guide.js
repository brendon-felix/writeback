// With Vite running: swift scripts/webkit-smoke.swift scripts/html-guide.js
async (page) => {
  const pattern = 'https://html-fixture.example.test/**';
  const routed = typeof page.route === 'function';
  let requests = 0;
  if (routed) await page.route(pattern, route => { requests++; return route.abort(); });
  try {
    const result = await page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  const a = { kind: 'folder', root: '/Synthetic test/HTML A', name: 'HTML A' };
  const b = { kind: 'folder', root: '/Synthetic test/HTML B', name: 'HTML B' };
  let workspace = a;
  const source = '# HTML guide\n\n<u>Underline</u> and <s>strike</s> with <span style="font-family: cursive; position: fixed; background-image: url(https://html-fixture.example.test/style)" class="example cm-editor">different text</span>.\n\n<div class="example">\n**literal** and `literal`\n</div>\n\n<!-- invisible comment -->\n\n<table>\n<tr>\n<td>Cell</td>\n</tr>\n</table>\n\n<table>\n\n<tr>\n\n<td>Not a table</td>\n\n</tr>\n\n</table>';
  const note = { summary: { id: 'guide', title: 'HTML guide', path: 'HTML guide.md', group: 'Workspace', modifiedMs: 0 }, text: source, revision: '1' };
  mockIPC(command => {
    if (command === 'get_workspace') return workspace;
    if (command === 'choose_workspace') return workspace = workspace === a ? b : a;
    if (command === 'vault_catalog') return { notes: [note.summary], folders: [] };
    if (command === 'read_note') return note;
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const keys = [a, b].flatMap(info => {
    const key = `writeback.layout.1.vault:${info.root}`;
    return [key, `${key}.expanded`, `${key}.html-snippet`];
  });
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  keys.forEach(key => localStorage.removeItem(key));
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(e => e.textContent.trim() === text);
  const noteBody = () => document.querySelector('#note-editor .cm-content');
  const styled = () => noteBody()?.querySelector('span.wb-author-html-example');
  const block = () => noteBody()?.querySelector('div.wb-author-html-example');
  const openNote = async () => {
    await wait(() => !document.querySelector('.workspace').inert, 'Vault switch unfinished');
    const row = await wait(() => button('HTML guide.md', document.querySelector('.rail-dock')), 'Missing fixture note');
    row.click();
    await wait(styled, 'Missing styled HTML');
  };
  const settings = async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    const dialog = await wait(() => document.querySelector('.workspace-settings[open]'), 'Missing Settings dialog');
    dialog.querySelector('#settings-tab-advanced').click();
    await wait(() => dialog.querySelector('textarea'), 'Missing HTML styles field');
    return dialog;
  };
  const color = () => styled() && getComputedStyle(styled()).color;
  const teal = 'rgb(0, 128, 128)';
  const switchVault = async (vault) => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', altKey: true, [navigator.platform.includes('Mac') ? 'metaKey' : 'ctrlKey']: true, bubbles: true }));
    await wait(() => workspace === vault && !document.querySelector('.workspace').inert, 'Failed to switch test vaults');
    await openNote();
  };
  const app = mount(Workspace, { target: document.getElementById('app') });
  try {
    await openNote();
    assert(getComputedStyle(styled()).fontFamily === 'cursive' && getComputedStyle(styled()).position !== 'fixed', 'Inline font missing or unsafe positioning survived');
    assert(!styled().classList.contains('cm-editor') && !styled().style.backgroundImage, 'Classes or remote style escaped sanitization');
    assert(noteBody().querySelector('u')?.textContent === 'Underline' && noteBody().querySelector('s')?.textContent === 'strike', 'Underline or strike missing');
    assert(noteBody().querySelectorAll('table').length === 1 && noteBody().querySelector('td').textContent === 'Cell', 'HTML block boundaries changed');
    assert(!noteBody().textContent.includes('invisible comment') && block().textContent.includes('**literal** and `literal`'), 'Comment or literal Markdown behavior changed');
    const dialog = await settings();
    const css = dialog.querySelector('textarea');
    css.value = '.example { color: teal; background-image: url(https://html-fixture.example.test/snippet); }';
    css.dispatchEvent(new Event('input', { bubbles: true }));
    assert(color() !== teal, 'Snippet activated without Apply');
    button('Apply HTML styles', dialog).click();
    await wait(() => color() === teal && getComputedStyle(block()).color === teal, 'Snippet did not style both span and div');
    dialog.querySelector('[aria-label="Close settings"]').click();
    await switchVault(b);
    assert(color() !== teal, 'Snippet leaked into a different vault');
    await switchVault(a);
    assert(color() === teal, 'Snippet did not restore with its vault');
    document.querySelector('.display-toggle[aria-label="Switch to Source"]').click();
    const editor = await wait(() => document.querySelector('#note-editor .wb-source'), 'Source mode did not activate');
    assert(EditorView.findFromDOM(editor).state.sliceDoc() === source, 'HTML formatting rewrote Markdown');
    assert(!styled(), 'Source mode retained rendered HTML');
    return { htmlGuide: true, explicitSnippets: true, workspaceIsolation: true, source: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
    });
    if (requests) throw new Error(`HTML styling attempted ${requests} remote requests`);
    return { ...result, networkChecked: routed };
  } finally { if (routed) await page.unroute(pattern); }
}
