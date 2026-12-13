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
  const state = text => newEditorState(text, { anchor: 0, head: 0 }, true, false, {
    onUpdate() {}, follow() {}, wiki: { resolve: () => 'note', source: 'host' },
    embeds: { read: async () => 'Embedded note content', follow() {} },
    loadImage: async () => new TextEncoder().encode('{"nodes":[],"edges":[]}').buffer,
    query: async () => ({ truncated: false, hits: [{ id: 'note', title: 'Query result' }] }),
  });
  const view = new EditorView({ parent, state: state(source) });
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const heads = () => [...parent.querySelectorAll('.wb-callout-head')];
  try {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    check(heads().length === 13, 'Missing built-in callout titles');
    const icons = heads().map(line => line.querySelector('.wb-callout-icon'));
    check(icons.every(icon => icon?.getBoundingClientRect().width === 16), 'Icons did not lay out at their intended size');
    check(heads().every(line => {
      const skin = getComputedStyle(line);
      return skin.borderInlineStartWidth === '0px' && parseFloat(skin.paddingInlineStart) >= 14 && parseFloat(skin.borderStartStartRadius) >= 8;
    }), 'Callouts should use padded, rounded cards rather than a quote rail');
    check(heads().every(line => !line.querySelector('button')), 'Nonfoldable callouts gained a disclosure');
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
    const [outer, inner] = heads();
    const expanded = outer.querySelector('.wb-callout-disclosure');
    const collapsed = inner.querySelector('.wb-callout-disclosure');
    const defaultTitle = inner.querySelector('.wb-callout-title').getBoundingClientRect();
    const customText = outer.querySelector('.wb-strong');
    const customTitle = customText.getBoundingClientRect();
    check(getComputedStyle(customText.querySelector('.wb-preview-quote-text') ?? customText).color === getComputedStyle(outer).color, 'The custom title lost its callout accent');
    check(getComputedStyle(inner, '::after').backgroundImage.includes('linear-gradient'), 'The nested card lost its parent-tinted gutters');
    for (const [button, title, head] of [[expanded, customTitle, outer], [collapsed, defaultTitle, inner]]) {
      const bounds = button.getBoundingClientRect();
      const icon = head.querySelector('.wb-callout-icon').getBoundingClientRect();
      check(bounds.left >= title.right - 1 && bounds.left - title.right < 12, 'Disclosure is not directly after the title');
      check(bounds.width >= 24 && bounds.height >= 24, 'Disclosure hit target is too small');
      const centerDelta = bounds.top + bounds.height / 2 - icon.top - icon.height / 2;
      check(Math.abs(centerDelta) < 3, `Disclosure and type icon are not aligned (${centerDelta.toFixed(1)}px)`);
    }
    const angle = button => getComputedStyle(button.querySelector('.wb-callout-arrow')).transform;
    check(angle(collapsed) !== 'none' && angle(expanded) === 'none', 'Chevron does not distinguish fold states');
    collapsed.focus();
    collapsed.click();
    check(heads().map(line => line.dataset.callout).join(',') === 'question,success,example', 'Alias or nested callout style did not render');
    const positions = heads().map(line => line.getBoundingClientRect().left);
    check(positions[0] < positions[1] && positions[1] < positions[2], 'Nested cards were not indented');
    check(heads()[1].querySelector('button') === document.activeElement && document.activeElement === collapsed, 'Disclosure lost keyboard focus or was replaced during the transition');
    check(collapsed.getAttribute('aria-expanded') === 'true', 'Disclosure state did not update');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    check(!heads().length && view.state.sliceDoc() === nested, 'Callouts changed the Markdown source');
    const compact = '# Callouts\n\n> [!tip]- A longer title that wraps naturally in a narrow pane\n> Hidden line one.\n> Hidden line two.\n\nFollowing paragraph.';
    parent.style.width = '340px';
    view.setState(state(compact));
    const card = heads()[0];
    const toggle = card.querySelector('.wb-callout-disclosure');
    const following = [...parent.querySelectorAll('.cm-line')].find(line => line.textContent === 'Following paragraph.');
    const cardBounds = card.getBoundingClientRect();
    check(following.getBoundingClientRect().top - cardBounds.bottom < parseFloat(getComputedStyle(following).lineHeight) + 2, 'Collapsing left extra empty editor rows');
    check(toggle.getBoundingClientRect().right <= cardBounds.right, 'A wrapped header clipped its disclosure');
    const rich = [
      '# Blocks', '', '> [!note]+ Blocks', '> Prose', '>', '> ---',
      '> ```query', '> example', '> ```', '>', '> ![[Map.canvas]]', '> ![[Note]]', '>',
      '> > [!tip]+ Inner', '> > | Left | Right |', '> > | --- | ---: |', '> > | **bold** | cell |',
      '> >', '> > ```js', '> > const x = 1;', '> > ```', '> >',
      '> > <div>', '> > Inline HTML', '> > </div>', '>', '> ![example](https://youtu.be/dQw4w9WgXcQ)',
      '', 'Outside the callout.',
    ].join('\n');
    parent.style.width = '500px';
    view.setState(state(rich));
    const [richHead, innerHead] = heads();
    const divider = parent.querySelector('.wb-rendered-divider');
    const table = parent.querySelector('.wb-rendered-table');
    const html = parent.querySelector('.wb-rendered-html');
    const media = parent.querySelector('.wb-web-embed');
    const attachment = parent.querySelector('div.wb-attachment');
    const note = parent.querySelector('.wb-note-embed');
    const query = parent.querySelector('.wb-rendered-query');
    const boxFor = widget => widget?.closest('.wb-callout');
    for (const [widget, head] of [
      [divider, richHead], [query, richHead], [attachment, richHead], [note, richHead],
      [table, innerHead], [html, innerHead], [media, richHead],
    ]) {
      const box = boxFor(widget);
      check(box && box.dataset.callout === head.dataset.callout, 'A block escaped its callout');
      check(getComputedStyle(box).backgroundColor === getComputedStyle(head).backgroundColor, 'A block lost its callout tint');
      const { left, right } = box.getBoundingClientRect();
      check(left === head.getBoundingClientRect().left && widget.getBoundingClientRect().left >= left + 13 && widget.getBoundingClientRect().right <= right - 13, 'A block lost its callout indent');
    }
    const direct = [...richHead.parentElement.children];
    const slices = direct.slice(direct.indexOf(richHead), direct.indexOf(boxFor(media)) + 1);
    check(slices.every((slice, i) => slice.classList.contains('wb-callout') && (!i ||
      Math.abs(slice.getBoundingClientRect().top - slices[i - 1].getBoundingClientRect().bottom) < 1)), 'A block preview left a gap in the callout');
    check(table.querySelector('tbody strong, tbody .wb-strong')?.textContent === 'bold' && table.querySelector('td:last-child').style.textAlign === 'right', 'Nested table lost its formatting');
    check(html.textContent.includes('Inline HTML') && !html.textContent.includes('>'), 'HTML rendered raw quote markers');
    check([...parent.querySelectorAll('.wb-code-line')].every(line => line.dataset.callout === 'tip' && !line.textContent.includes('>')), 'Code leaked quote markers or lost its nested style');
    check(boxFor(html).classList.contains('wb-callout-end') && boxFor(media).classList.contains('wb-callout-end'), 'A final block did not round off its callout');
    for (const [markdown, selector] of [['> ---', '.wb-rendered-divider'], ['> ![[Map.canvas]]', '.wb-attachment'], ['> ![[Note]]', '.wb-note-embed']]) {
      view.dispatch({ selection: { anchor: rich.indexOf(markdown) } });
      check(!parent.querySelector(selector) && [...parent.querySelectorAll('.cm-line')].some(line => line.textContent === markdown), 'Moving onto a block did not reveal its Markdown');
    }
    table.querySelector('[aria-label="Edit table source"]').click();
    check(!parent.querySelector('.wb-rendered-table') && view.state.doc.lineAt(view.state.selection.main.head).text === '> > | Left | Right |', 'Table source was not reachable');
    view.dispatch({ selection: { anchor: 0 } });
    richHead.querySelector('.wb-callout-disclosure').click();
    check(!parent.querySelector('.wb-rendered-divider, .wb-web-embed, .wb-rendered-table') && heads().length === 1, 'Collapsing left block previews visible');
    check(view.state.sliceDoc() === rich, 'Rendering or folding changed the source');
    return { builtIns: 13, dark: true, light: true, nested: true, trailingDisclosure: true, focus: true, compact: true, richBlocks: true, source: true };
  } finally { view.destroy(); parent.remove(); }
})
