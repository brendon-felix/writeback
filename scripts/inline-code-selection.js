// With Vite running: swift scripts/webkit-smoke.swift scripts/inline-code-selection.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView, Vim, getCM } = await import('/scripts/editor-smoke.ts');
  const { newEditorState } = await import('/src/editor.ts');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  const expect = (ok, message) => { if (!ok) throw new Error(message); };
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:280px';
  document.body.append(host);
  const text = 'Before `first second third fourth fifth sixth seventh eighth ninth tenth` after';
  const start = text.indexOf('third');
  const state = newEditorState(text, { anchor: start, head: start }, true, true, { onUpdate() {}, follow() {} });
  const view = new EditorView({ state, parent: host });
  const path = () => host.querySelector('.wb-selection path');
  try {
    view.focus();
    const cm = getCM(view);
    for (const key of ['v', 'e']) Vim.handleKey(cm, key, 'user');
    await frame(); await frame();
    const ink = view.contentDOM.querySelector('.wb-inline-code');
    const paper = host.querySelector('.wb-inline-code-layer');
    expect(paper && path(), 'Expected separate backplate and Visual-mode selection layers');
    const pieces = [...ink.getClientRects()].filter(rect => rect.width && rect.height);
    const plates = [...paper.children].map(node => node.getBoundingClientRect());
    expect(pieces.length > 1 && pieces.length === plates.length && pieces.every((box, i) =>
      ['left', 'top', 'width', 'height'].every(key => Math.abs(box[key] - plates[i][key]) < .5)),
      'Each soft-wrapped inline code fragment must keep its own fitted backplate');
    const z = Number(getComputedStyle(host.querySelector('.wb-selection-layer')).zIndex);
    expect(getComputedStyle(ink).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      getComputedStyle(paper.firstElementChild).backgroundColor !== 'rgba(0, 0, 0, 0)' &&
      Number(getComputedStyle(paper).zIndex) < z && z < 0,
      'Inline code background must be below the selection, with text above both');
    const selected = path().getBoundingClientRect();
    expect(plates.some(box => box.top < selected.bottom && box.bottom > selected.top &&
      box.left < selected.left && box.right > selected.right), 'Only part of an inline code row should be selected');
    Vim.handleKey(cm, '<Esc>', 'user');
    await frame(); await frame();
    expect(!path() && paper.children.length > 0, 'The code background must remain when leaving Visual mode');
    return { visualSelection: true, partialInlineCode: true, wrappedBackplates: true };
  } finally {
    view.destroy();
    host.remove();
  }
})
