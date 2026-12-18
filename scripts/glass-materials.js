// With Vite running, verify material roles in a real browser (including WKWebView).
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/node_modules/.vite/deps/@codemirror_view.js');
  const { openSearchPanel } = await import('/node_modules/.vite/deps/@codemirror_search.js');
  const { newEditorState } = await import('/src/editor.ts');
  const workspace = document.createElement('div');
  workspace.className = 'workspace';
  workspace.style.setProperty('--rail-width', '242px');
  workspace.innerHTML = '<aside class="rail-dock"><div class="rail dock-panel"><div class="rail-titlebar"></div><div class="tab-row active">Selected note</div></div></aside><aside class="rail drawer frosted visible"><div class="rail-titlebar"></div></aside><button class="icon-button sidebar-toggle glass"></button><main class="note-pane"><div class="top-edge"></div><header class="window-bar"></header><div class="editor-host"></div><button class="display-toggle glass"></button></main><dialog class="picker legible">Test picker</dialog>';
  document.body.append(workspace);
  const view = new EditorView({ parent: workspace.querySelector('.editor-host'), state: newEditorState('Test note', { anchor: 0, head: 0 }, false, false, { onUpdate() {}, follow() {} }) });
  const dialog = workspace.querySelector('dialog');
  const root = document.documentElement;
  const wasWindows = root.classList.contains('windows');
  const wasMac = root.classList.contains('mac');
  const blur = style => style.backdropFilter || style.webkitBackdropFilter;
  const alpha = style => Number(style.backgroundColor.match(/rgba\([^)]*,\s*([\d.]+)\)$/)?.[1] ?? 1);
  try {
    root.classList.remove('windows', 'mac');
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
    if (rgb(getComputedStyle(workspace.querySelector('.tab-row'))) !== (light ? '63,101,102' : '136,171,172')) throw new Error('Wrong active tab color');
    const samples = { '.dock-panel': [blur(dock), dock.backgroundColor] };
    for (const [selector, radius, opacity] of [
      ['.drawer', 30, .97], ['.display-toggle', 20, .5],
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
    root.classList.remove('windows');
    root.classList.add('mac');
    const titlebar = workspace.querySelector('.window-bar');
    const edge = workspace.querySelector('.top-edge');
    const toggle = workspace.querySelector('.sidebar-toggle');
    const panel = workspace.querySelector('.dock-panel');
    const frame = workspace.getBoundingClientRect();
    const rail = panel.getBoundingClientRect();
    const shell = getComputedStyle(panel);
    if (rail.left !== frame.left || rail.top !== frame.top || rail.bottom !== frame.bottom || rail.width !== 242 || shell.borderRadius !== '0px' || shell.boxShadow !== 'none' || shell.borderRightWidth !== '1px') {
      throw new Error('macOS sidebar should be flush with the frame and separated by a divider');
    }
    if (rgb(shell) !== (light ? '240,239,237' : '35,35,38')) throw new Error('Wrong macOS sidebar tint');
    if (getComputedStyle(drawer).top !== '52px' || getComputedStyle(drawer).left !== '0px' || getComputedStyle(drawer).borderRadius !== '0px') throw new Error('The macOS drawer should attach to the edge below the titlebar');
    if (titlebar.offsetHeight !== 52 || edge.offsetHeight !== 52 || toggle.offsetWidth !== 36 || toggle.offsetHeight !== 36 || toggle.offsetTop !== 8) throw new Error('macOS titlebar and controls are not aligned');
    if (getComputedStyle(edge, '::after').content !== 'none' || getComputedStyle(edge, '::before').content !== 'none') throw new Error('macOS titlebar should not draw a masked scroll-edge fade');
    const idleEdge = getComputedStyle(edge);
    if (!titlebar.matches(':hover') && (alpha(idleEdge) !== 0 || blur(idleEdge) !== 'none')) throw new Error('macOS titlebar should be clear at rest');
    edge.parentElement.setAttribute('data-titlebar-underlap', '');
    const edgeStyle = getComputedStyle(edge);
    const frosted = !reduced && (CSS.supports('backdrop-filter', 'blur(20px)') || CSS.supports('-webkit-backdrop-filter', 'blur(20px)'));
    if (Math.abs(alpha(edgeStyle) - (frosted ? (light ? .91 : .88) : 1)) > .01 || !blur(edgeStyle)?.startsWith(frosted ? 'blur(20px)' : 'none')) throw new Error('Wrong macOS titlebar frosting or reduced-transparency fallback');
    samples.mac = { sidebar: shell.backgroundColor, titlebar: edgeStyle.backgroundColor, blur: blur(edgeStyle) };
    return samples;
  } finally {
    root.classList.toggle('mac', wasMac);
    root.classList.toggle('windows', wasWindows);
    view.destroy();
    workspace.remove();
  }
})
