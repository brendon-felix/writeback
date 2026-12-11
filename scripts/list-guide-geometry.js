// With Vite running, use Playwright CLI's run-code --filename to verify list alignment.
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { newEditorState } = await import('/src/editor.ts');
  const host = Object.assign(document.createElement('div'), { className: 'editor-host' });
  host.style.cssText = 'position:fixed;inset:0 auto auto 0;height:500px;width:850px';
  document.body.append(host);
  const text = '# Sample\n\n- Parent\n  - Child\n    - Grandchild\n- Another root';
  const view = new EditorView({ parent: host, state: newEditorState(text, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
  const row = label => [...view.contentDOM.querySelectorAll('.wb-list-line')].find(line => line.textContent.includes(label));
  const center = rect => rect.left + rect.width / 2;
  const guide = (line, depth = 1) => {
    const css = getComputedStyle(line, '::before');
    const step = parseFloat(css.width) / Number(line.style.getPropertyValue('--wb-list-depth'));
    return line.getBoundingClientRect().left + parseFloat(css.insetInlineStart) + .5 + (depth - 1) * step;
  };
  const near = (a, b) => { if (!Number.isFinite(a) || Math.abs(a - b) > .75) throw new Error(`Not aligned: ${a}, ${b}`); };
  try {
    const parent = row('Parent');
    const child = row('Child');
    const grandchild = row('Grandchild');
    const parentX = center(parent.querySelector('.wb-list-bullet').getBoundingClientRect());
    const childX = center(child.querySelector('.wb-list-bullet').getBoundingClientRect());
    near(guide(child), parentX);
    near(guide(grandchild), parentX);
    near(guide(grandchild, 2), childX);

    view.dispatch({ selection: { anchor: text.indexOf('- Parent') } });
    const dash = row('Parent').querySelector('.wb-list-source-marker');
    const range = document.createRange();
    range.selectNodeContents(dash);
    near(center(range.getBoundingClientRect()), parentX);
    near(guide(row('Child')), parentX);
    if (view.state.sliceDoc() !== text) throw new Error('Editor changed the Markdown');
    return { parent: parentX, child: childX, dash: center(range.getBoundingClientRect()), grandchildGuides: [guide(grandchild), guide(grandchild, 2)] };
  } finally { view.destroy(); host.remove(); }
})
