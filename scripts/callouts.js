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
    return { builtIns: 13, dark: true, light: true, nested: true, trailingDisclosure: true, focus: true, compact: true, source: true };
  } finally { view.destroy(); parent.remove(); }
})
