// With Vite running: swift scripts/webkit-smoke.swift scripts/rich-markdown.js
async (page) => page.evaluate(async () => {
  await import('/src/styles.css');
  const { EditorView } = await import('/scripts/editor-smoke.ts');
  const { newEditorState, previewMode, sourceDisplay } = await import('/src/editor.ts');
  const parent = document.createElement('div');
  parent.className = 'editor-host';
  parent.style.cssText = 'position:fixed;inset:0 auto auto 0;height:540px;width:810px';
  document.body.append(parent);
  const source = [
    '# Rich Markdown', '', 'A formula: $e^{i\\pi}+1=0$.', '', '$$', '\\frac{a}{b}=c', '$$', '',
    String.raw`$$\begin{eqnarray*}`,
    String.raw`t_\text{row hit} &=& \text{CL} + \text{transfer time} \\`,
    String.raw`&=& 9 \,\text{ns} + 4 \,\text{ns} = \boxed{13 \,\text{ns}}`,
    String.raw`\end{eqnarray*}$$`, '', '---', '',
    '<details><summary>More info</summary><p>HTML content</p><img src="https://image.invalid/tracker.gif"></details>', '',
    '| Column | Value |', '| :--- | ---: |', '| **Bold** | 7 |', '',
    '![[Diagram.png|48]]', '', '> [!tip]- Read this', '> Example body', '', 'End.',
  ].join('\n');
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLrtAAAAABJRU5ErkJggg==';
  const requests = [];
  const view = new EditorView({ parent, state: newEditorState(source, { anchor: 0, head: 0 }, true, true, {
    onUpdate() {}, follow() {}, async loadImage(path) {
      requests.push(path);
      return Uint8Array.from(atob(png), char => char.charCodeAt(0)).buffer;
    },
  }) });
  const wait = async (check, message) => {
    for (let i = 0; i < 80; i++) { const result = check(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 16)); }
    throw new Error(message);
  };
  const assert = (result, message) => { if (!result) throw new Error(message); };
  try {
    await wait(() => parent.querySelectorAll('.katex').length === 3, 'The inline and display math did not render');
    const aligned = parent.querySelectorAll('.wb-math-display .katex-display')[1];
    assert(aligned.querySelectorAll('mtr').length === 2, 'The eqnarray did not render both rows');
    await Promise.race([document.fonts.load('16px KaTeX_Main'), new Promise((_, reject) => setTimeout(() => reject(new Error('Math font load stalled')), 2500))]);
    const equation = parent.querySelector('.wb-math-display .katex-display');
    assert(equation.getBoundingClientRect().height > 18, 'The display formula was not laid out as math');
    assert(document.fonts.check('16px KaTeX_Main'), 'Packaged math font did not load');
    const divider = parent.querySelector('.wb-rendered-divider');
    assert(divider?.querySelector('hr')?.getBoundingClientRect().width > 100, 'Horizontal rule did not project across the text column');
    assert(!divider.querySelector('button'), 'Horizontal rule still has an Edit button');
    const summary = parent.querySelector('summary');
    summary.click();
    assert(summary.parentElement.open && !summary.parentElement.querySelector('[src]'), 'Safe details did not expand or retained a remote resource');
    assert(getComputedStyle(parent.querySelector('th:last-child')).textAlign === 'right', 'Column alignment was not kept');
    const image = await wait(() => {
      const image = parent.querySelector('.wb-image img');
      return image?.naturalWidth === 1 && image;
    }, 'The local attachment did not decode');
    assert(image.width === 48 && requests.join() === 'Diagram.png', 'Image size or vault-only fetching failed');
    const opener = await wait(() => parent.querySelector('[aria-label="Expand callout"]'), 'Collapsed callout missing');
    opener.click();
    await wait(() => parent.textContent.includes('Example body'), 'Callout did not open');
    parent.querySelector('[aria-label="Edit math source"]').click();
    assert(view.state.selection.main.head === source.indexOf('$$'), 'Edit did not select the original equation');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    assert(!parent.querySelector('.wb-rendered, .wb-image') && view.state.sliceDoc() === source, 'Source mode did not preserve the Markdown');
    return { math: true, font: true, divider: true, html: true, table: true, image: true, callout: true, source: true };
  } finally { view.destroy(); parent.remove(); }
})
