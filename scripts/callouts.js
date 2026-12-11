// With Vite running: swift scripts/webkit-smoke.swift scripts/callouts.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
  const parent = document.body.appendChild(document.createElement('div'));
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:720px;width:810px';
  const types = ['note', 'abstract', 'info', 'todo', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote'];
  const source = '# Callouts\n\n' + types.map(type => `> [!${type}]`).join('\n\n');
  const state = text => newEditorState(text, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} });
  const view = new EditorView({ parent, state: state(source) });
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const heads = () => [...parent.querySelectorAll('.wb-callout-head')];
  try {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    check(heads().length === 13, 'Missing built-in callout titles');
    const icons = heads().map(line => line.querySelector('.wb-callout-icon'));
    check(icons.every(icon => icon?.getBoundingClientRect().width === 16), 'Icons did not lay out at their intended size');
    check(new Set(icons.map(icon => icon.firstElementChild.getAttribute('d'))).size === 13, 'Types share an icon');
    const snapshot = () => heads().map(line => ({ text: getComputedStyle(line).color, background: getComputedStyle(line).backgroundColor }));
    parent.style.colorScheme = 'dark';
    const dark = snapshot();
    parent.style.colorScheme = 'light';
    const light = snapshot();
    for (const scheme of [dark, light]) {
      check(new Set(scheme.map(color => color.text)).size === 13, 'Callout text colors are not all distinct');
      check(new Set(scheme.map(color => color.background)).size === 13, 'Callout backgrounds are not all distinct');
    }
    check(light.every((color, i) => color.text !== dark[i].text && color.background !== dark[i].background), 'A palette did not change with the color scheme');
    const nested = '# Callouts\n\n> [!faq]+ Custom **title**\n> > [!done]-\n> > > [!example] Nested example\n> > > Body text';
    view.setState(state(nested));
    const collapsed = heads()[1].querySelector('button');
    collapsed.focus();
    collapsed.click();
    check(heads().map(line => line.dataset.callout).join(',') === 'question,success,example', 'Alias or nested callout style did not render');
    const positions = heads().map(line => line.getBoundingClientRect().left);
    check(positions[0] < positions[1] && positions[1] < positions[2], 'Nested cards were not indented');
    check(heads()[1].querySelector('button') === document.activeElement, 'Disclosure lost keyboard focus');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    check(!heads().length && view.state.sliceDoc() === nested, 'Callouts changed the Markdown source');
    return { builtIns: 13, dark: true, light: true, nested: true, source: true };
  } finally { view.destroy(); parent.remove(); }
})
