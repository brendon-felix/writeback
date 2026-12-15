// With Vite running: swift scripts/webkit-smoke.swift scripts/gallery-formatting.js
async (page) => page.evaluate(async () => {
  const { mockIPC, mockWindows } = await import('/node_modules/@tauri-apps/api/mocks.js');
  const { EditorView, mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: Workspace } = await import('/src/Workspace.svelte');
  await import('/src/styles.css');
  mockWindows('main');
  const vault = { kind: 'folder', root: '/Synthetic/Gallery formatting', name: 'Gallery formatting' };
  const formatting = [
    'Inline `code` and [[Target|wiki]].', '', '[Markdown link](Target.md) and [external](https://example.test/).', '',
    '```sql', 'SELECT name FROM users WHERE id = 42;', '```', '', '> **Bold and *italic***; ==plain== and ==🟢~~revised~~==.', '',
    '- [ ] To do', '- [x] Done',
  ].join('\n');
  const math = 'Before the equation: $$x^2$$ after the equation.\n\nOn several lines: $$\n\\frac{a}{b} = c\n$$ closing prose.';
  const notes = [['format', 'Formatting', formatting], ['math', 'Math', math], ['target', 'Target', 'A link destination.']].map(([id, title, text]) => ({
    summary: { id, title, path: `${title}.md`, group: 'Workspace', modifiedMs: 1 }, text, revision: '1',
  }));
  mockIPC((command, args) => {
    if (command === 'get_workspace') return vault;
    if (command === 'vault_catalog') return { folders: [], notes: notes.map(row => row.summary) };
    if (command === 'read_note') return notes.find(row => row.summary.id === args.id);
    if (command === 'pending_local_files') return { notes: [], errors: [] };
  }, { shouldMockEvents: true });
  const key = `writeback.layout.1.vault:${vault.root}`;
  const previous = localStorage.getItem(key);
  localStorage.setItem(key, JSON.stringify({ active: 'format', tabs: ['format'], modal: false, live: true }));
  const app = mount(Workspace, { target: document.getElementById('app') });
  const wait = async (test, message) => {
    for (let i = 0; i < 120; i++) { const result = test(); if (result) return result; await new Promise(resolve => requestAnimationFrame(resolve)); }
    throw new Error(message);
  };
  const assert = (value, message) => { if (!value) throw new Error(message); };
  const rect = element => element.getBoundingClientRect();
  const card = id => document.querySelector(`[data-gallery-note="${id}"] .note-preview-content`);
  const editor = () => document.querySelector('#note-editor > .cm-editor');
  try {
    const sql = await wait(() => editor()?.querySelector('.wb-code-line .wb-code-keyword'), 'Missing SQL highlighting in Live Preview');
    const keywordColor = getComputedStyle(sql).color;
    assert(keywordColor !== getComputedStyle(sql.closest('.cm-line')).color, 'SQL keyword should not use the default text color');
    const noteCode = await wait(() => editor()?.querySelector('.wb-inline-code'), 'Missing inline code in note');
    const codeStyle = getComputedStyle(noteCode);
    const codeBackplate = await wait(() => editor().querySelector('.wb-inline-code-backplate'), 'Missing inline code background in note');
    const noteCodeStyle = { color: codeStyle.color, background: getComputedStyle(codeBackplate).backgroundColor, font: codeStyle.fontFamily };
    const taskStyles = box => {
      const shape = getComputedStyle(box, '::before');
      return [shape.backgroundColor, shape.borderColor, shape.borderRadius, box.querySelector('path')?.getAttribute('d')];
    };
    const taskRatio = box => rect(box).height / parseFloat(getComputedStyle(box.closest('.cm-line, [data-preview-prose]')).lineHeight);
    const liveTasks = await wait(() => {
      const tasks = [...editor().querySelectorAll('.wb-checkbox')];
      return tasks.length === 2 && tasks.map(box => ({ styles: taskStyles(box), ratio: taskRatio(box) }));
    }, 'Missing tasks in Live Preview');
    const highlightStyle = element => {
      const style = getComputedStyle(element);
      return {
        radius: parseFloat(style.borderTopLeftRadius), font: parseFloat(style.fontSize), background: style.backgroundColor,
        inline: [style.paddingInlineStart, style.paddingInlineEnd].map(parseFloat),
        block: [style.paddingBlockStart, style.paddingBlockEnd].map(parseFloat),
      };
    };
    const liveHighlight = highlightStyle(editor().querySelector('.wb-highlight'));
    const highlightBackground = liveHighlight.background;
    const liveLinks = [...editor().querySelectorAll('.wb-wiki, [data-web-link]')];
    assert(liveLinks.length === 3 && liveLinks.every(link => getComputedStyle(link).textDecorationLine.includes('underline')),
      'Live Preview links should stay underlined');
    (await wait(() => document.querySelector('.rail-gallery:not([disabled])'), 'Missing Gallery entry')).click();
    const preview = await wait(() => card('format'), 'Missing formatting card');
    const inline = preview.querySelector('code.wb-inline-code');
    assert(inline?.textContent === 'code', 'Inline code was not rendered as code');
    const inlineStyle = getComputedStyle(inline);
    assert(inlineStyle.color === noteCodeStyle.color && inlineStyle.backgroundColor === noteCodeStyle.background && inlineStyle.fontFamily === noteCodeStyle.font,
      'Gallery inline code did not share the note style');
    const links = [...preview.querySelectorAll('.wb-wiki, .wb-web-link')];
    assert(links.map(link => link.textContent).join(',') === 'wiki,Markdown link,external', 'Gallery lost a link label or style');
    assert(links.every(link => !getComputedStyle(link).textDecorationLine.includes('underline')), 'Gallery links should not be underlined');
    assert(!preview.querySelector('a[href], [role="link"], [tabindex]'), 'Card excerpts must not add interactive links');
    const block = preview.querySelector('.gallery-code');
    assert(block?.textContent.includes('SELECT name FROM users WHERE id = 42;') && getComputedStyle(block).backgroundColor !== 'rgba(0, 0, 0, 0)', 'Code block was missing its background');
    const galleryKeyword = await wait(() => block.querySelector('.wb-code-keyword'), 'Missing SQL highlighting in Gallery');
    assert(getComputedStyle(galleryKeyword).color === keywordColor, 'SQL highlighting should match in Live Preview and Gallery');
    const [first, second] = preview.querySelectorAll('[data-preview-prose]');
    assert(rect(second).top - rect(first).bottom > 4, 'Blank-line separated paragraphs were still cramped');
    const quote = preview.querySelector('.quote');
    const italic = quote?.querySelector('strong em');
    assert(italic?.textContent === 'italic' && getComputedStyle(italic).fontStyle === 'italic' && Number(getComputedStyle(italic).fontWeight) >= 650,
      'Nested bold and italic were not preserved inside the quote');
    const [plain, colored] = quote.querySelectorAll('mark');
    assert(plain?.textContent === 'plain' && getComputedStyle(plain).backgroundColor === highlightBackground && highlightBackground !== 'rgba(0, 0, 0, 0)',
      'Gallery highlight did not use the Live Preview background');
    assert(colored?.querySelector('s')?.textContent === 'revised' && getComputedStyle(colored).backgroundColor !== highlightBackground,
      'Gallery lost a colored highlight or the nested strikethrough');
    const galleryHighlight = highlightStyle(plain);
    assert(galleryHighlight.radius > 2 && galleryHighlight.radius < liveHighlight.radius &&
      Math.abs(galleryHighlight.radius / galleryHighlight.font - liveHighlight.radius / liveHighlight.font) < .01 &&
      highlightStyle(colored).radius === galleryHighlight.radius,
      'Highlights should have rounder corners that scale with their text size in Live Preview and Gallery');
    assert([liveHighlight, galleryHighlight, highlightStyle(colored)].every(({ inline, block, font }) =>
      inline.every(padding => Math.abs(padding / font - .12) < .01) && block.every(padding => padding === 0)),
      'Highlights should have subtle text-relative padding on the sides only');
    const tasks = [...preview.querySelectorAll('.wb-task-box')];
    assert(tasks.length === 2 && !tasks[0].hasAttribute('data-filled') && tasks[1].hasAttribute('data-filled'), 'Gallery lost the two task states');
    assert(tasks.every((box, i) => JSON.stringify(taskStyles(box)) === JSON.stringify(liveTasks[i].styles)), 'Gallery checkboxes did not share the Live Preview appearance');
    assert(tasks.every((box, i) => Math.abs(taskRatio(box) - liveTasks[i].ratio) < 0.02), 'Gallery checkboxes did not match the Live Preview line-height proportion');
    assert(tasks.every(box => {
      const row = rect(box.closest('[data-preview-prose]'));
      return Math.abs(rect(box).top + rect(box).height / 2 - (row.top + row.height / 2)) < 1;
    }), 'Gallery checkboxes were not centered on their text lines');
    assert(!preview.querySelector('input, button, [role="checkbox"], [tabindex]'), 'Card excerpts must not add interactive checkboxes');

    const rendered = await wait(() => {
      const container = card('math');
      return container?.querySelectorAll('.gallery-math .katex-display').length === 2 && container;
    }, 'The Gallery did not render math attached to prose');
    const [formula] = rendered.querySelectorAll('.gallery-math');
    assert(rect(formula).top >= rect(formula.previousElementSibling).bottom, 'Gallery math overlapped the preceding text');
    rendered.closest('button').click();
    const liveFormula = await wait(() => {
      const rendered = editor()?.querySelectorAll('.wb-rendered-math');
      return rendered?.length === 2 && rendered[0];
    }, 'Live Preview did not render both attached formulas');
    assert(rect(liveFormula).top >= rect(liveFormula.previousElementSibling).bottom - 1, 'Live Preview did not put the equation below the prose');
    const editorView = EditorView.findFromDOM(editor());
    assert(editorView.state.sliceDoc() === math, 'Rendering changed Markdown source');
    return { inlineCode: true, codeBlocks: true, links: true, paragraphSpacing: true, checkboxes: true, nestedFormatting: true, highlights: true, galleryMath: true, liveMath: true };
  } finally {
    await unmount(app);
    if (previous === null) localStorage.removeItem(key); else localStorage.setItem(key, previous);
  }
})
