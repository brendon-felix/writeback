// With the dev server running, open its URL in Playwright CLI, then run:
// npx -y @playwright/cli run-code --filename scripts/selection-geometry.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { Vim, getCM } = await import('/node_modules/.vite/deps/@replit_codemirror-vim.js');
  const { newEditorState } = await import('/src/editor.ts');
  const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
  async function measure() { await frame(); await frame(); }
  function expect(condition, message) { if (!condition) throw new Error(message); }
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:700px';
  document.body.append(host);
  const text = 'One\nA much wider second line\n\nLast';
  const makeState = (doc, modal) => newEditorState(doc, { anchor: 0, head: 0 }, true, modal, { onUpdate() {}, follow() {} });
  const view = new EditorView({ state: makeState(text, true), parent: host });
  const markers = () => [...host.querySelectorAll('.wb-selection path')];
  const path = () => markers()[0];
  const inside = (x, y) => path().isPointInFill(new DOMPoint(x, y));
  try {
    view.focus();
    const cm = getCM(view);
    for (const key of ['V', 'j', 'j', 'j']) Vim.handleKey(cm, key, 'user');
    await measure();
    const shape = path().getAttribute('d');
    const selected = path().getBBox();
    expect(markers().length === 1 && shape.split('M ').length === 2, 'Expected one continuous outline across the blank line');
    expect(shape.includes(' Q '), 'The outline should have rounded corners');
    const y = selected.y + 12;
    expect(inside(selected.x + 5, y) && !inside(selected.x + 70, y), 'First line should hug its short text');
    expect(inside(selected.x + 70, y + view.defaultLineHeight), 'Second line should be wider');
    expect(inside(selected.x + 5, y + view.defaultLineHeight / 2), 'Adjacent rows should not have a seam');
    expect(getComputedStyle(host.querySelector('.cm-selectionBackground')).visibility === 'hidden', 'Stock gutter fill is still visible');
    expect(view.state.sliceDoc() === text, 'Highlighting must not change the document');

    Vim.handleKey(cm, '<Esc>', 'user');
    await measure();
    expect(!markers().length, 'Leaving visual mode must clear the highlight');
    view.setState(makeState(text, false));
    view.dispatch({ selection: { anchor: view.state.doc.line(4).from + 2, head: 1 } });
    await measure();
    expect(!inside(selected.x + 3, y) && inside(selected.x + 15, y),
      'Character selections should retain their partial start');
    expect(!inside(selected.x + 25, y + 3 * view.defaultLineHeight), 'Character selections should retain their partial end');

    view.dispatch({ selection: { anchor: 0, head: 3 } });
    await measure();
    const widthWithoutNewline = path().getBBox().width;
    view.dispatch({ selection: { anchor: 0, head: 4 } });
    await measure();
    const newlineTail = path().getBBox().width - widthWithoutNewline;
    expect(newlineTail >= 3 && newlineTail <= 5, 'Selecting a newline should add a small visible tail');
    const blankLine = view.state.doc.line(3).from;
    view.dispatch({ selection: { anchor: blankLine, head: blankLine + 1 } });
    await measure();
    expect(Math.abs(path().getBBox().width - newlineTail) < .25, 'A newline on a blank line should match the inline tail width');

    view.setState(makeState('Keep **bold** and `code` together', false));
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    await measure();
    expect(path().getAttribute('d').split('M ').length === 2, 'Adjacent Markdown syntax spans should share one highlight');

    host.style.width = '280px';
    const wrapped = 'Wide text that will wrap over several rows at this width. ' + 'Some more words to wrap.';
    view.setState(makeState(wrapped, false));
    view.dispatch({ selection: { anchor: 0, head: wrapped.length } });
    await measure();
    const wrappedBox = path().getBBox();
    expect(wrappedBox.height > 2 * view.defaultLineHeight, 'Expected to cover multiple soft-wrapped rows');
    expect(path().getAttribute('d').split('M ').length === 2, 'Soft-wrapped rows should share a continuous outline');
    expect(wrappedBox.width < 250, 'Wrapped highlights should not extend into the gutter');
    host.style.width = '700px';
    const mixed = 'Before\n\n```js\nconst x = 1;\n\nconsole.log(x);\n```\n\n- Parent\n  - Child\nLast';
    view.setState(makeState(mixed, true));
    for (const key of ['V', ...Array(9).fill('j')]) Vim.handleKey(getCM(view), key, 'user');
    await measure();
    expect(path().getAttribute('d').split('M ').length === 2, 'Vim selection split around a code block or nested list');
    const scroller = view.scrollDOM.getBoundingClientRect();
    const inRow = (row, offset) => {
      const rect = row.getBoundingClientRect();
      return inside(rect.left - scroller.left + offset + view.scrollDOM.scrollLeft,
        rect.top - scroller.top + rect.height / 2 + view.scrollDOM.scrollTop);
    };
    const code = [...view.contentDOM.querySelectorAll('.wb-code-line')];
    const list = [...view.contentDOM.querySelectorAll('.wb-list-line')];
    expect(code.every(row => inRow(row, 2)), 'The selection must include code padding, including on empty lines');
    expect(list.every(row => inRow(row, 2)), 'The selection must include the visual list indent');
    const backplate = getComputedStyle(code[0], '::after');
    const layer = getComputedStyle(host.querySelector('.wb-selection-layer'));
    expect(getComputedStyle(code[0]).backgroundColor === 'rgba(0, 0, 0, 0)' &&
      Number(backplate.zIndex) < Number(layer.zIndex) && Number(layer.zIndex) < 0,
      'Code background should paint beneath the selection, with text above both');

    view.setState(makeState(mixed, false));
    const start = mixed.indexOf('x =');
    view.dispatch({ selection: { anchor: start, head: mixed.indexOf('Child') + 2 } });
    await measure();
    expect(!inRow([...view.contentDOM.querySelectorAll('.wb-code-line')][1], 2), 'A mid-line start must not select code padding');
    expect([...view.contentDOM.querySelectorAll('.wb-list-line')].every(row => inRow(row, 2)), 'A selection crossing lists must include their indents');
    return { joinedSelection: true, partialSelection: true, joinedWraps: true, codeBlocks: true, listIndents: true };
  } finally {
    view.destroy();
    host.remove();
  }
})
