// With Vite running: swift scripts/webkit-smoke.swift scripts/new-tab.js
async (page) => page.evaluate(async () => {
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: NewTab } = await import('/src/NewTab.svelte');
  await import('/src/styles.css');
  const target = document.getElementById('app');
  const calls = [];
  const props = {
    notes: [{ id: 'recent', title: 'Recent example', group: 'Workspace' }], mod: '⌘', needsVault: false,
    onNewNote: () => calls.push('new'), onQuickOpen: () => calls.push('quick'),
    onOpenFile: () => calls.push('file'), onSearch: () => calls.push('search'),
    onOpenNote: id => calls.push(id), onOpenVault() {}, onPreview() {},
  };
  const assert = (condition, message) => { if (!condition) throw new Error(message); };
  const mountTab = () => mount(NewTab, { target, props });
  let app = mountTab();
  try {
    const buttons = [...target.querySelectorAll('.actions button')];
    const boxes = buttons.map(button => button.getBoundingClientRect());
    assert(boxes.length === 4 && boxes.every((box, i) => box.width > 0 && box.left === boxes[0].left &&
      box.width === boxes[0].width && (!i || box.top > boxes[i - 1].bottom)), 'Actions were not stacked in a single column');
    const recent = target.querySelector('details');
    const summary = recent.querySelector('summary');
    const note = recent.querySelector('button');
    assert(!recent.open && !note.getBoundingClientRect().height, 'Recent notes should start collapsed');
    const firstTop = boxes[0].top;
    summary.click();
    assert(recent.open && note.getBoundingClientRect().height > 0, 'Recent notes did not open');
    assert(buttons[0].getBoundingClientRect().top === firstTop, 'Expanding Recent notes moved the actions');
    note.click();
    summary.click();
    assert(!recent.open && !note.getBoundingClientRect().height, 'Recent notes did not collapse again');
    for (const button of buttons) button.click();
    assert(calls.join(',') === 'recent,new,quick,file,search', 'Opening a recent note or invoking an action did not work');
    summary.click();
    await unmount(app);
    app = mountTab();
    assert(!target.querySelector('details').open, 'A fresh tab inherited the previous expansion');
    return { verticalActions: true, collapsedByDefault: true, togglesAndOpensNotes: true };
  } finally { await unmount(app); }
})
