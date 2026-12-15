// With Vite running: swift scripts/webkit-smoke.swift scripts/vault-workspace.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  mockWindows('main');
  let selected = { kind: 'none' };
  let next = null;
  let chosen = 0;
  let failSave = false;
  let revision = 1;
  const alpha = { kind: 'folder', root: '/Synthetic test/Alpha', name: 'Alpha' };
  const beta = { kind: 'folder', root: '/Synthetic test/Beta', name: 'Beta' };
  const note = (id, title, path, text) => ({ summary: { id, title, path, group: 'Workspace', modifiedMs: 0 }, text, revision: '1' });
  const folders = {
    Alpha: [
      note('index', 'Index', 'Index.md', 'Start here\n\n[[Topics/Topic|Go to topic]] [[Missing note]]\n\n[[still typing\n\n![[Topics/Embedded#^summary]]'),
      note('topic', 'Topic', 'Topics/Topic.md', 'Synthetic topic text'),
      note('embedded', 'Embedded', 'Topics/Embedded.md', 'An **embedded** paragraph. ^summary\n\nOutside this excerpt.'),
    ],
    Beta: [note('other', 'Other note', 'Other note.md', 'Unrelated vault')],
  };
  const paths = { Alpha: ['Topics', 'Empty'], Beta: [] };
  const recovery = [];
  let requestedChange;
  const catalog = () => ({ notes: (folders[selected.name] ?? []).map(row => row.summary), folders: paths[selected.name] ?? [] });
  mockIPC((command, args) => {
    const notes = folders[selected.name] ?? [];
    if (command === 'get_workspace') return selected;
    if (command === 'choose_workspace') { chosen++; if (next) selected = next; return next; }
    if (command === 'list_notes') return notes.map(row => row.summary);
    if (command === 'vault_catalog') return catalog();
    if (command === 'change_vault_tree') {
      const action = requestedChange = args.action;
      const destination = [action.parent, action.name].filter(Boolean).join('/');
      const matches = path => path === action.path || path.startsWith(`${action.path}/`);
      if (action.kind === 'new-folder') paths[selected.name].push(destination);
      const linkUpdates = [];
      if (action.kind === 'relocate') {
        if (action.updateLinks) {
          const oldLink = action.path.replace(/\.md$/, '');
          for (const row of notes) {
            const from = row.text.indexOf(`[[${oldLink}|`);
            if (from < 0) continue;
            const start = from + 2;
            const to = start + oldLink.length;
            const insert = destination.replace(/\.md$/, '');
            linkUpdates.push({ id: row.summary.id, previous: row.revision, revision: 'renamed', changes: [{ from: start, to, insert }] });
            row.text = row.text.slice(0, start) + insert + row.text.slice(to);
            row.revision = 'renamed';
          }
        }
        paths[selected.name] = paths[selected.name].map(path => matches(path) ? destination + path.slice(action.path.length) : path);
        for (const row of notes.filter(row => matches(row.summary.path))) {
          const path = destination + row.summary.path.slice(action.path.length);
          row.summary = { ...row.summary, path, id: `moved:${path}`, title: path.split('/').at(-1).replace(/\.md$/, '') };
        }
      }
      if (action.kind === 'remove') {
        recovery.push(...notes.filter(row => matches(row.summary.path)));
        folders[selected.name] = notes.filter(row => !matches(row.summary.path));
        paths[selected.name] = paths[selected.name].filter(path => !matches(path));
        return { ...catalog(), recovery: '.writeback-trash/example' };
      }
      return { ...catalog(), linkUpdates };
    }
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
    if (command === 'create_note') {
      if (selected !== alpha) throw new Error('Creating a note did not use the active vault');
      const name = args.name ?? 'Untitled.md';
      const path = [args.folder, name].filter(Boolean).join('/');
      const created = note(`new:${path}`, name.replace(/\.md$/, ''), path, '');
      notes.push(created);
      return created;
    }
    if (command === 'save_note') {
      if (failSave) throw new Error('Synthetic stale revision');
      const match = notes.find(row => row.summary.id === args.id);
      if (!match) throw new Error('The active vault changed before saving');
      match.text = args.text;
      match.revision = String(++revision);
      return { ...match };
    }
  }, { shouldMockEvents: true });
  await import('/src/styles.css');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  const target = document.getElementById('app');
  const keys = ['writeback.layout.1.local-files', ...[alpha, beta].flatMap(info => {
    const key = `writeback.layout.1.vault:${info.root}`;
    return [key, `${key}.expanded`];
  })];
  const backup = new Map(keys.map(key => [key, localStorage.getItem(key)]));
  keys.forEach(key => localStorage.removeItem(key));
  const wait = async (test, message) => {
    for (let i = 0; i < 80; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const button = (text, scope = document) => [...scope.querySelectorAll('button')].find(button => button.textContent.trim() === text);
  const rail = () => document.querySelector('.rail-dock');
  const tree = () => rail().querySelector('[aria-label="Vault files"]');
  const hasRailView = mode => {
    const other = mode === 'tabs' ? 'files' : 'tabs';
    return rail().querySelector(`.rail-${mode}-view`)?.getClientRects().length > 0
      && rail().querySelector(`.rail-${other}-view`)?.getClientRects().length === 0
      && rail().querySelector(`[aria-label="Show ${mode}"]`)?.getAttribute('aria-pressed') === 'true';
  };
  const showRail = async mode => {
    rail().querySelector(`[aria-label="Show ${mode}"]`).click();
    await wait(() => hasRailView(mode), `Sidebar did not show only ${mode}`);
  };
  const editor = () => document.querySelector('#note-editor > .cm-editor');
  const treeAction = async (label, text) => {
    const rows = [...tree().querySelectorAll('[data-tree-path]')];
    const positions = () => {
      const top = rows[0].getBoundingClientRect().top;
      return rows.map(row => row.getBoundingClientRect().top - top);
    };
    const before = positions();
    button(label, tree()).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    const menu = await wait(() => document.querySelector('.note-menu[open]'), `Missing overlay menu for ${label}`);
    assert(positions().every((top, i) => Math.abs(top - before[i]) < 0.1), `Opening ${label}'s menu moved the file rows`);
    return wait(() => button(text, menu), `Missing ${text} action for ${label}`);
  };
  const action = async (label, text) => {
    const control = await treeAction(label, text);
    control.click();
    return wait(() => document.querySelector('.vault-dialog[open]'), 'Missing vault action dialog');
  };
  const enterName = (dialog, name) => {
    const input = dialog.querySelector('input');
    input.value = name;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    dialog.querySelector('[type=submit]').click();
  };
  const clickFolder = label => button(label, tree()).click();
  const tabCount = () => rail().querySelectorAll('.tab-row').length;
  const modifierClick = (element, modifier) => element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, [modifier]: true }));
  const currentText = () => editor() && EditorView.findFromDOM(editor()).state.sliceDoc();
  const press = (key, options = {}) => document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
  const accel = /Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey';
  const chooseCommand = async label => {
    press('P', { code: 'KeyP', shiftKey: true, [accel]: true });
    const item = await wait(() => {
      const palette = document.querySelector('.command-palette[open]');
      return palette && button(label, palette);
    }, `Missing command: ${label}`);
    item.click();
    await wait(() => !document.querySelector('.command-palette[open]'), 'Command palette did not close');
  };
  const focusTree = () => press('E', { code: 'KeyE', shiftKey: true, [accel]: true });
  const openVault = () => press('o', { code: 'KeyO', altKey: true, [accel]: true });
  const focusedPath = () => document.activeElement?.dataset.treePath;
  let app = mount(Workspace, { target });
  try {
    const open = await wait(() => button('Open Folder as Vault…', document.querySelector('.new-tab') ?? document), 'Missing first-run vault action');
    await wait(() => document.querySelector('.new-tab .open-vault'), 'Missing onboarding button');
    assert(!editor(), 'An unconfigured workspace should not load preview notes');
    open.click();
    await wait(() => chosen === 1 && !document.querySelector('.workspace').inert, 'Cancel did not return to first-run state');
    assert(document.querySelector('.new-tab h1').textContent === 'Open a vault', 'Cancel should preserve the launcher');
    next = alpha;
    document.querySelector('.new-tab .open-vault').click();
    await wait(() => button('Alpha', rail()) && !document.querySelector('.workspace').inert, 'Vault name not visible');
    assert(hasRailView('files'), 'A new vault should show Files without the tabs list');
    assert(![...document.querySelectorAll('.rail button')].some(row => /^(New note|Quick open|(Open Folder as Vault|Open File|Search All Notes)…)$/.test(row.getAttribute('aria-label') ?? row.textContent.trim())), 'Global note actions should not be in either sidebar');
    assert(button('Topics', tree()) && button('Empty', tree()) && !button('Topic.md', tree()) && !editor(), 'Vault should show collapsed folders including empty ones');
    assert(!tree().querySelector('button:not([data-tree-path])'), 'The vault tree showed a separate row actions button');
    button('Alpha', tree()).click();
    await Promise.resolve();
    assert(!document.querySelector('.note-menu[open]'), 'Primary click on the vault root opened its context menu');
    press('o', { code: 'KeyO', [accel]: true });
    const closeFilePicker = await wait(() => document.querySelector('.file-picker[open] [aria-label="Close Open File"]'), 'Open File shortcut did not reveal the picker');
    closeFilePicker.click();
    clickFolder('Topics');
    await Promise.resolve();
    assert(button('Topic.md', tree()), 'Opening a folder did not update on the next render');
    assert(!JSON.parse(localStorage.getItem(`writeback.layout.1.vault:${alpha.root}.expanded`) ?? '[]').includes('Topics'), 'Folder expansion wrote to storage on the interaction path');
    clickFolder('Topics');
    await wait(() => !button('Topic.md', tree()), 'Closing a folder did not hide its note');
    press('p', { code: 'KeyP', [accel]: true });
    const input = await wait(() => document.querySelector('dialog[open] [aria-label="Find a note"]'), 'Quick Open did not open');
    input.value = 'Topics/Topic';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const result = await wait(() => {
      const rows = [...document.querySelectorAll('.picker-items button')];
      return rows.length === 1 && rows[0].textContent.includes('Topics/Topic.md') && rows[0];
    }, 'Nested path did not match in Quick Open');
    result.click();
    await wait(() => currentText() === 'Synthetic topic text', 'Quick Open did not open the nested note');
    assert(button('Topic.md', tree()), 'Quick Open did not reveal the active note’s ancestors');
    await showRail('tabs');
    assert(currentText() === 'Synthetic topic text', 'Changing the sidebar view changed the note');
    document.querySelector('.sidebar-toggle').click();
    await wait(() => rail().inert, 'Sidebar did not hide');
    focusTree();
    await wait(() => !rail().inert && hasRailView('files') && focusedPath() === 'Topics/Topic.md', 'Focus shortcut did not switch to Files at the active note');
    press('h');
    await wait(() => focusedPath() === 'Topics' && !button('Topic.md', tree()), 'h did not collapse the containing folder');
    press('l');
    await wait(() => focusedPath() === 'Topics' && button('Topic.md', tree()), 'l did not expand the selected folder');
    press('l');
    assert(focusedPath() === 'Topics/Embedded.md', 'l did not move to the first child of an expanded folder');
    press('j');
    assert(focusedPath() === 'Topics/Topic.md', 'j did not select the next note');
    press('k');
    assert(focusedPath() === 'Topics/Embedded.md', 'k did not select the preceding note');
    press('-');
    assert(focusedPath() === 'Topics' && button('Topic.md', tree()), '- did not select the parent without collapsing it');
    press('g'); press('g');
    assert(focusedPath() === '', 'gg did not select the vault root');
    press('2'); press('j');
    assert(focusedPath() === 'Topics', '2j did not move two visible rows');
    press('{', { shiftKey: true });
    assert(focusedPath() === 'Empty', '{ did not jump to the previous folder');
    press('G', { shiftKey: true });
    assert(focusedPath() === 'Index.md', 'G did not jump to the last row');
    press('u', { ctrlKey: true });
    assert(focusedPath() !== undefined && focusedPath() !== 'Index.md', 'Ctrl+U did not move up the tree');
    press('G', { shiftKey: true });
    press('t');
    await wait(() => currentText()?.startsWith('Start here') && tabCount() === 2, 't did not open the selected note in a new tab');
    await showRail('tabs');
    rail().querySelector('[aria-label="Close Index"]').click();
    await wait(() => currentText() === 'Synthetic topic text' && tabCount() === 1, 'Closing Index did not return to Topic');
    focusTree();
    await wait(() => focusedPath() === 'Topics/Topic.md', 'Focus shortcut did not find Topic');
    press('Escape');
    await wait(() => editor().contains(document.activeElement), 'Escape did not return focus to the editor');
    focusTree();
    await wait(() => focusedPath() === 'Topics/Topic.md', 'Focus shortcut did not return to the tree');
    focusTree();
    await wait(() => editor().contains(document.activeElement), 'Repeating the focus shortcut did not return to the editor');
    await chooseCommand('Disable Vim Editing');
    focusTree();
    await wait(() => focusedPath() === 'Topics/Topic.md', 'The tree focus shortcut should work with Vim off');
    press('k');
    assert(focusedPath() === 'Topics/Topic.md', 'Vim motions should not run when Vim is off');
    press('ArrowUp');
    assert(focusedPath() === 'Topics/Embedded.md', 'Arrow navigation should still work when Vim is off');
    press('Escape');
    await chooseCommand('Enable Vim Editing');
    button('Index.md', rail()).click();
    let link = await wait(() => editor()?.querySelector('[data-note="Topics/Topic"]'), 'Existing vault wikilink did not render');
    await wait(() => tabCount() === 1 && !rail().querySelector('[aria-label="Close Topic"]'), 'Plain tree click did not replace the current tab');
    const missing = editor().querySelector('[data-note="Missing note"]');
    const draftLink = editor().querySelector('.wb-wiki-source.wb-wiki-unresolved');
    assert(missing && getComputedStyle(missing).color === getComputedStyle(link).color && +getComputedStyle(missing).opacity < +getComputedStyle(link).opacity, 'Missing links should use a faded version of the normal link color');
    assert(draftLink?.textContent === '[[still typing' && +getComputedStyle(draftLink).opacity < 1, 'Unfinished links should remain visible but faded');
    const embed = await wait(() => editor()?.querySelector('.wb-note-embed-body .cm-editor'), 'Block embed did not render from the vault catalog');
    assert(embed.querySelector('.wb-strong')?.textContent === 'embedded' && !embed.textContent.includes('Outside this excerpt.'), 'The embedded block lost formatting or included content outside its range');
    const frame = embed.closest('.wb-note-embed');
    assert(frame.children.length === 1 && frame.firstElementChild.classList.contains('wb-note-embed-body'), 'Embedded note should only display its content');
    const border = getComputedStyle(frame);
    assert(border.borderTopWidth === '1px' && ['Left', 'Right', 'Bottom'].every(side =>
      border[`border${side}Width`] === border.borderTopWidth && border[`border${side}Color`] === border.borderTopColor), 'Embedded note did not have one uniform border');
    const indexView = EditorView.findFromDOM(editor());
    failSave = true;
    indexView.dispatch({ changes: { from: indexView.state.doc.length, insert: '\n\nNavigation draft' } });
    link = await wait(() => editor()?.querySelector('[data-note="Topics/Topic"]'), 'Wikilink disappeared after editing');
    link.click();
    await wait(() => document.body.textContent.includes('current note could not be saved'), 'Plain link did not wait for the save');
    assert(currentText().endsWith('Navigation draft') && tabCount() === 1, 'Failed save lost the draft or changed tabs');
    failSave = false;
    link.click();
    await wait(() => currentText() === 'Synthetic topic text', 'Existing vault wikilink did not resolve');
    const linkView = EditorView.findFromDOM(editor());
    await wait(() => linkView.dom.hasAttribute('data-wb-caret-parked') && document.activeElement === linkView.contentDOM,
      'Following a wikilink did not park the destination caret');
    linkView.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    assert(!linkView.dom.hasAttribute('data-wb-caret-parked'), 'Enter did not restore the linked note caret');
    await wait(() => tabCount() === 1 && !rail().querySelector('[aria-label="Close Index"]'), 'Plain wikilink did not replace the current tab');
    assert(folders.Alpha[0].text.endsWith('Navigation draft'), 'Replacing the tab did not save its text');
    const indexRow = button('Index.md', tree());
    indexRow.focus();
    indexRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
    const keyboardMenu = await wait(() => document.querySelector('.note-menu[open]'), 'Shift+F10 did not open the file context menu');
    keyboardMenu.dispatchEvent(new Event('cancel', { cancelable: true }));
    await wait(() => document.activeElement === indexRow && !document.querySelector('.note-menu[open]'), 'Dismissal did not return focus to the file row');
    const newTreeTab = await treeAction('Index.md', 'Open in new tab');
    newTreeTab.click();
    await wait(() => currentText()?.endsWith('Navigation draft') && tabCount() === 2, 'Tree menu did not open a new tab');
    modifierClick(button('Embedded.md', tree()), 'ctrlKey');
    await wait(() => currentText()?.startsWith('An **embedded** paragraph') && tabCount() === 3, 'Ctrl-clicking a tree row did not open a new tab');
    await showRail('tabs');
    rail().querySelector('[aria-label="Close Embedded"]').click();
    await wait(() => currentText()?.endsWith('Navigation draft') && tabCount() === 2, 'Closing a tab did not return to Index');
    rail().querySelector('[aria-label="Close Topic"]').click();
    await wait(() => tabCount() === 1, 'Topic tab did not close');
    link = editor().querySelector('[data-note="Topics/Topic"]');
    link.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    const linkMenu = await wait(() => document.querySelector('.note-menu[open]'), 'Link context menu did not open');
    button('Open in new tab', linkMenu).click();
    await wait(() => currentText() === 'Synthetic topic text' && tabCount() === 2 && editor().hasAttribute('data-wb-caret-parked'),
      'Link menu did not open a new tab with the caret parked');
    rail().querySelector('[aria-label="Close Topic"]').click();
    link = await wait(() => editor()?.querySelector('[data-note="Topics/Topic"]'), 'Closing Topic did not return to Index');
    modifierClick(link, 'metaKey');
    await wait(() => currentText() === 'Synthetic topic text' && tabCount() === 2 && editor().hasAttribute('data-wb-caret-parked'),
      'Cmd-clicking a link did not open a new tab with the caret parked');
    await showRail('files');
    const topicView = EditorView.findFromDOM(editor());
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    const renameTopic = await wait(() => document.querySelector('.vault-dialog[open]'), 'F2 did not open Rename');
    assert(renameTopic.querySelector('input').value === 'Topic' && renameTopic.querySelector('[type=checkbox]').checked, 'Rename did not select the filename stem or default to link updates');
    enterName(renameTopic, 'Renamed note');
    await wait(() => button('Renamed note.md', tree()) && !document.querySelector('.vault-dialog[open]'), 'Active note rename did not update the tree');
    assert(EditorView.findFromDOM(editor()) === topicView && currentText() === 'Synthetic topic text', 'Rename replaced the open editor or its text');
    document.querySelector('.breadcrumbs .note-title').click();
    const clickedRename = await wait(() => document.querySelector('.vault-dialog[open]'), 'Clicking the title did not open Rename');
    button('Cancel', clickedRename).click();
    button('Index.md', rail()).click();
    await wait(() => currentText()?.includes('[[Topics/Renamed note|Go to topic]]'), 'Open background session did not receive the link rewrite');
    enterName(await action('Empty', 'New folder…'), 'Subfolder');
    await wait(() => button('Subfolder', tree()), 'New folder did not appear under Empty');
    enterName(await action('Subfolder', 'New note here…'), 'Draft');
    await wait(() => button('Draft.md', tree()) && currentText() === '', 'Named note did not appear in the requested folder');
    const crumbs = () => [...document.querySelectorAll('.breadcrumbs button')];
    const path = () => crumbs().map(crumb => crumb.textContent.trim()).join(' / ');
    assert(path() === 'Alpha / Empty / Subfolder / Draft.md', 'Breadcrumb did not show the actual relative filename and both folders');
    clickFolder('Empty');
    await wait(() => !button('Subfolder', tree()), 'Could not collapse the breadcrumb ancestors');
    await showRail('tabs');
    document.querySelector('.sidebar-toggle').click();
    await wait(() => rail().inert, 'Could not hide the sidebar');
    const tabsBeforeGallery = tabCount();
    const activeTab = () => rail().querySelector('.tab-main[aria-current="page"]')?.closest('[data-tab-key]').dataset.tabKey;
    const noteTab = activeTab();
    const galleryLocation = () => document.querySelector('#vault-gallery:not([inert])')
      && document.querySelector('nav[aria-label="Gallery path"] [aria-current="page"]')?.textContent?.trim();
    const back = () => document.querySelector('[aria-label="View history"] button[aria-label="Back"]').click();
    button('Subfolder', document.querySelector('.breadcrumbs')).click();
    await wait(() => galleryLocation() === 'Subfolder', 'Folder breadcrumb did not open its Gallery');
    assert(rail().inert && hasRailView('tabs') && !button('Subfolder', tree()), 'Breadcrumb opened or expanded the file tree');
    crumbs()[1].click();
    await wait(() => galleryLocation() === 'Empty', 'Parent breadcrumb did not open its Gallery');
    crumbs()[0].click();
    await wait(() => galleryLocation() === 'Alpha', 'Vault breadcrumb did not open the Gallery root');
    assert(tabCount() === tabsBeforeGallery && activeTab() === noteTab, 'Breadcrumb navigation changed tabs');
    back();
    await wait(() => galleryLocation() === 'Empty', 'Back did not restore the parent Gallery');
    back();
    await wait(() => galleryLocation() === 'Subfolder', 'Back did not restore the nested Gallery');
    back();
    await wait(() => currentText() === '' && path().endsWith('Draft.md'), 'Back did not restore the note');
    crumbs()[0].click();
    await wait(() => galleryLocation() === 'Alpha', 'Vault breadcrumb in a note did not open Gallery');
    back();
    await wait(() => currentText() === '' && activeTab() === noteTab, 'Back did not restore the same note tab');
    document.querySelector('.sidebar-toggle').click();
    await wait(() => !rail().inert, 'Could not show the sidebar');
    await showRail('files');
    if (button('Empty', tree()).getAttribute('aria-expanded') === 'true') clickFolder('Empty');
    await wait(() => !button('Subfolder', tree()), 'Could not collapse the folder before opening it from the tree');
    (await treeAction('Empty', 'Open in Gallery')).click();
    await wait(() => galleryLocation() === 'Empty', 'Folder menu did not open Gallery');
    assert(tabCount() === tabsBeforeGallery && activeTab() === noteTab && hasRailView('files') && !button('Subfolder', tree()), 'Folder menu changed tabs, sidebar view, or tree expansion');
    (await treeAction('Alpha', 'Open in Gallery')).click();
    await wait(() => galleryLocation() === 'Alpha', 'Vault tree menu did not open the Gallery root');
    back();
    await wait(() => galleryLocation() === 'Empty', 'Back did not restore the folder opened from the tree');
    back();
    await wait(() => currentText() === '' && button('Draft.md', tree()), 'Back did not restore the note from the tree visit');
    const movedView = EditorView.findFromDOM(editor());
    movedView.dispatch({ changes: { from: 0, insert: 'Before move' }, selection: { anchor: 5 } });
    const move = await action('Draft.md', 'Move to folder…');
    move.querySelector('select').value = 'Topics';
    move.querySelector('select').dispatchEvent(new Event('change', { bubbles: true }));
    failSave = true;
    move.querySelector('[type=submit]').click();
    await wait(() => move.querySelector('[role=alert]')?.textContent.includes('Save pending edits'), 'Failed save did not block moving');
    assert(requestedChange.kind === 'new-folder', 'Move reached the filesystem after a failed save');
    failSave = false;
    move.querySelector('[type=submit]').click();
    await wait(() => button('Draft.md', tree())?.title === 'Topics/Draft.md' && !document.querySelector('.vault-dialog[open]'), 'Move did not update the tree');
    assert(EditorView.findFromDOM(editor()) === movedView && movedView.state.selection.main.head === 5, 'The moved note lost its mounted view or selection');
    assert(path() === 'Alpha / Topics / Draft.md', 'Breadcrumb did not update after moving the note');
    assert(folders.Alpha.find(row => row.summary.path === 'Topics/Draft.md').text === 'Before move', 'Move did not flush pending edits');
    movedView.dispatch({ changes: { from: 0, insert: 'After: ' } });
    const rename = await action('Topics', 'Rename…');
    enterName(rename, 'Renamed topics');
    await wait(() => button('Draft.md', tree())?.title === 'Renamed topics/Draft.md' && !document.querySelector('.vault-dialog[open]'), 'Folder rename did not update its descendants');
    assert(EditorView.findFromDOM(editor()) === movedView && currentText() === 'After: Before move', 'Folder rename replaced the mounted editor');
    const drag = new DataTransfer();
    button('Draft.md', tree()).dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: drag }));
    const root = button('Alpha', tree());
    root.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: drag }));
    await wait(() => root.closest('.tree-row').classList.contains('drop'), 'Root did not indicate a valid drop target');
    root.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: drag }));
    await wait(() => button('Draft.md', tree())?.title === 'Draft.md' && !document.querySelector('.vault-dialog[open]'), 'Dropping on the root did not move the note');
    const remove = await action('Draft.md', 'Move to Trash…');
    remove.querySelector('[type=submit]').click();
    await wait(() => !button('Draft.md', tree()) && !editor(), 'Trashing an open note did not remove the tree row and editor');
    assert(recovery.at(-1).text === 'After: Before move', 'Trashing did not keep saved bytes');
    const removeFolder = await action('Empty', 'Move to Trash…');
    removeFolder.querySelector('[type=submit]').click();
    await wait(() => !button('Empty', tree()) && !document.querySelector('.vault-dialog[open]'), 'Removing a folder did not update the tree');
    button('Index.md', rail()).click();
    await wait(() => editor()?.querySelector('[data-note="Topics/Renamed note"].wb-wiki-unresolved'), 'A renamed destination should fade the old wikilink');
    press('n', { code: 'KeyN', [accel]: true });
    await wait(() => editor() && currentText() === '', 'New note did not open at the vault root');
    const view = EditorView.findFromDOM(editor());
    view.dispatch({ changes: { from: 0, insert: '# Exact Markdown\n' } });
    await showRail('tabs');
    next = beta;
    failSave = true;
    openVault();
    await wait(() => document.querySelector('.status-banner.error')?.textContent.includes('Save pending edits'), 'Failed save did not block vault switching');
    assert(chosen === 2 && selected === alpha, 'Vault switching proceeded after a failed save');
    failSave = false;
    openVault();
    await wait(() => hasRailView('files') && button('Beta', rail()) && !document.querySelector('.workspace').inert, 'Second vault did not open in its own Files view');
    assert(folders.Alpha.at(-1).text === '# Exact Markdown\n', 'Switch did not flush pending edits');
    await wait(() => !button('Renamed topics', tree()) && !editor(), 'Previous vault notes leaked into this vault');
    next = alpha;
    openVault();
    await wait(() => currentText() === '# Exact Markdown\n' && hasRailView('tabs'), 'Switching back did not restore the vault’s editor and Tabs view');
    await unmount(app);
    app = mount(Workspace, { target });
    await wait(() => currentText() === '# Exact Markdown\n' && hasRailView('tabs'), 'Relaunch did not restore the selected vault, tab, and sidebar view');
    await showRail('files');
    assert(button('Renamed topics', tree())?.getAttribute('aria-expanded') === 'true', 'Folder expansion did not survive relaunch');
    return { onboarding: true, folders: true, quickOpen: true, treeFocus: true, treeMotions: true, overlayMenus: true, wiki: true, replaceTab: true, openInNewTab: true, namedNote: true, move: true, folderRename: true, noteRename: true, linkUpdate: true, dragToRoot: true, trash: true, failedSave: true, flush: true, isolatedLayouts: true, sidebarViews: true, breadcrumbs: true, restore: true };
  } finally {
    await unmount(app);
    for (const [key, value] of backup) value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value);
  }
})
