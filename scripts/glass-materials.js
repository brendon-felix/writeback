// With Vite running, verify material roles in a real browser (including WKWebView).
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { openSearchPanel } = await import('/node_modules/.vite/deps/@codemirror_search.js');
  const { newEditorState } = await import('/src/editor.ts');
  const workspace = document.createElement('div');
  workspace.className = 'workspace rail-collapsed';
  workspace.style.setProperty('--rail-width', '242px');
  workspace.innerHTML = '<div class="rail dock-panel"><div class="rail-actions"><button>New note</button><button>Quick open</button></div><div class="tab-row active">Selected note</div></div><aside class="rail drawer frosted visible"></aside><main class="note-pane"><div class="top-edge"></div><div class="editor-host"></div><div class="note-actions glass"></div></main><dialog class="picker legible">Test picker</dialog>';
  document.body.append(workspace);
  const view = new EditorView({ parent: workspace.querySelector('.editor-host'), state: newEditorState('Test note', { anchor: 0, head: 0 }, false, false, { onUpdate() {}, follow() {} }) });
  const dialog = workspace.querySelector('dialog');
  const root = document.documentElement;
  const wasWindows = root.classList.contains('windows');
  const blur = style => style.backdropFilter || style.webkitBackdropFilter;
  const alpha = style => Number(style.backgroundColor.match(/rgba\([^)]*,\s*([\d.]+)\)$/)?.[1] ?? 1);
  try {
    root.classList.remove('windows');
    openSearchPanel(view);
    dialog.showModal();
    const drawer = workspace.querySelector('.drawer');
    const drawerStyle = getComputedStyle(drawer);
    if (drawerStyle.position !== 'fixed' || drawerStyle.borderRadius !== '19px' || drawerStyle.top !== '8px' || drawerStyle.left !== '8px') {
      throw new Error('The hover sidebar should be a floating, inset frosted drawer');
    }
    const reduced = matchMedia('(prefers-reduced-transparency: reduce)').matches;
    if (!reduced && !/saturate\((1\.7|170%)\)/.test(blur(drawerStyle))) throw new Error('Drawer saturation does not match Subthread');
    const dock = getComputedStyle(workspace.querySelector('.dock-panel'));
    const light = matchMedia('(prefers-color-scheme: light)').matches;
    const rgb = style => style.backgroundColor.match(/\d+/g)?.slice(0, 3).map(Number).join(',');
    if (blur(dock) !== 'none' || Math.abs(alpha(dock) - (reduced ? 1 : .96)) > .01 || rgb(dock) !== (light ? '252,251,247' : '22,22,24')) {
      throw new Error(`The dock should match Subthread's settled canvas: ${dock.backgroundColor}, ${blur(dock)}`);
    }
    if (rgb(drawerStyle) !== (light ? '255,254,250' : '28,26,28')) throw new Error(`Wrong drawer tint: ${drawerStyle.backgroundColor}`);
    const buttons = [...workspace.querySelectorAll('.rail-actions button')].map(button => rgb(getComputedStyle(button)));
    if (buttons.some(color => color !== (light ? '179,90,36' : '238,150,75'))) throw new Error(`Wrong sidebar action color: ${buttons}`);
    if (rgb(getComputedStyle(workspace.querySelector('.tab-row'))) !== (light ? '63,101,102' : '136,171,172')) throw new Error('Wrong active tab color');
    const samples = { '.dock-panel': [blur(dock), dock.backgroundColor] };
    for (const [selector, radius, opacity] of [
      ['.drawer', 30, .97], ['.note-actions', 20, .5],
      ['.cm-panels-top', 20, .5], ['dialog', 30, .9],
    ]) {
      const node = workspace.querySelector(selector);
      if (!node) throw new Error(`Missing ${selector}`);
      const style = getComputedStyle(node);
      samples[selector] = [blur(style), style.backgroundColor];
      const expectedBlur = reduced ? 'none' : `blur(${radius}px)`;
      if (!blur(style)?.startsWith(expectedBlur) || Math.abs(alpha(style) - (reduced ? 1 : opacity)) > .01) throw new Error(`${selector}: ${samples[selector]}`);
    }
    const topEdge = getComputedStyle(workspace.querySelector('.top-edge'), '::before');
    if (reduced ? topEdge.display !== 'none' : !blur(topEdge)?.startsWith('blur(10px)')) throw new Error('Wrong scroll-edge blur');
    root.classList.add('windows');
    for (const selector of Object.keys(samples)) {
      const style = getComputedStyle(workspace.querySelector(selector));
      if (blur(style) !== 'none' || alpha(style) !== 1) throw new Error(`${selector} did not fall back to a solid surface`);
    }
    return samples;
  } finally {
    root.classList.toggle('windows', wasWindows);
    view.destroy();
    workspace.remove();
  }
})
