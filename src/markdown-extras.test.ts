// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { syntaxTree } from '@codemirror/language';
import { gotoHeading, newEditorState, previewMode, sourceDisplay } from './editor';
import { renderSafeHtml } from './html-preview';
import { htmlSnippet } from './html-style';

function mount(markdown: string, live = true, modal = false) {
  const parent = document.body.appendChild(document.createElement('div'));
  const follow = vi.fn();
  const openWeb = vi.fn();
  const searchTag = vi.fn();
  const view = new EditorView({ parent, state: newEditorState(markdown, { anchor: 0, head: 0 }, live, modal, { onUpdate() {}, follow, openWeb, searchTag }) });
  return { view, parent, follow, openWeb, searchTag, destroy() { view.destroy(); parent.remove(); } };
}

const sample = [
  '# Markdown scratchpad', '',
  'Inline $e^{i\\pi}+1=0$ and `literal $x$`.', '',
  '$$', '\\begin{aligned} a &= b + c \\\\', 'd &= \\frac{1}{2} \\end{aligned}', '$$', '',
  '$$x^2$$', '',
  '* * *', '',
  '<details>', '<summary>More information</summary>', '<p>Plain **Markdown** inside <u>HTML</u>.</p>', '</details>', '',
  'An inline <kbd>Esc</kbd> and ==🟢**highlight**== with #study/physics and %%hidden words%%.', '',
  '%%', 'A block comment', '%%', '',
  'A table follows:', '',
  '| Name | Value |', '| :--- | ---: |', '| **Alpha** | $x^2$ |', '| [[Reference\\|See note]] | <kbd>G</kbd> |', '',
  '> [!warning]- Read first', '> This body is collapsed. **Important**.', '',
  'A named footnote[^source].', '',
  '[^source]: A useful reference.', '  Continued on its own line.', '',
  'Link: [Vault note](Study/File.md#Topic) or [Website](https://example.test/).', '',
  'Setext Heading', '==============', '', 'End.',
].join('\n');

describe('rich Markdown Live Preview', () => {
  it.each([true, false])('activates valid tags with Live Preview %s, even at the caret', (live) => {
    const source = '# Title\n\n#Inbox/To-read #📚 #1984 #bad//path `#code` %% #comment %% [[Note#anchor]] [#label](#target) \\#escape https://example.test/#no';
    const { parent, view, searchTag, destroy } = mount(source, live, true);
    try {
      view.dispatch({ selection: { anchor: source.indexOf('#Inbox') + 2 } });
      const links = [...parent.querySelectorAll<HTMLElement>('[data-tag]')];
      expect(links.map(link => link.dataset.tag)).toEqual(['Inbox/To-read', '📚']);
      links[0].click();
      links[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      expect(searchTag.mock.calls).toEqual([['Inbox/To-read'], ['📚']]);
      expect(view.state.doc.toString()).toBe(source);
    } finally { destroy(); }
  });
  it('gives every built-in callout a distinct icon and title, with case-insensitive aliases and fallback', () => {
    const builtIns = ['note', 'abstract', 'info', 'todo', 'tip', 'success', 'question', 'warning', 'failure', 'danger', 'bug', 'example', 'quote'];
    const aliases = { summary: 'abstract', tldr: 'abstract', hint: 'tip', important: 'tip', check: 'success', done: 'success', help: 'question', faq: 'question', caution: 'warning', attention: 'warning', fail: 'failure', missing: 'failure', error: 'danger', cite: 'quote' };
    const inspect = (types: string[]) => {
      const source = '# Callouts\n\n' + types.map(type => `> [!${type.toUpperCase()}]`).join('\n\n');
      const { parent, view, destroy } = mount(source);
      try {
        const headers = [...parent.querySelectorAll<HTMLElement>('.wb-callout-head')];
        expect(headers).toHaveLength(types.length);
        expect(view.state.doc.toString()).toBe(source);
        return headers.map(line => ({ kind: line.dataset.callout, title: line.textContent?.trim(), path: line.querySelector('.wb-callout-icon path')?.getAttribute('d') }));
      } finally { destroy(); }
    };
    const canonical = inspect(builtIns);
    expect(new Set(canonical.map(callout => callout.path)).size).toBe(builtIns.length);
    const alternate = [...Object.keys(aliases), 'custom-todo', 'constructor'];
    for (const [i, callout] of [...canonical, ...inspect(alternate)].entries()) {
      const type = [...builtIns, ...alternate][i];
      const kind = builtIns.includes(type) ? type : Object.hasOwn(aliases, type) ? aliases[type as keyof typeof aliases] : 'note';
      const title = type.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join(' ');
      expect(callout.path).toBeTruthy();
      expect(callout).toEqual({ kind, title, path: canonical[builtIns.indexOf(kind)].path });
    }
  });

  it('renders nested callouts with independent disclosure and preserves formatted custom titles', () => {
    const source = '# Callouts\n\n> [!Question]+ Outer **question** [[Topic|Topic link]]\n> > [!Todo]- Inner task\n> > > [!Example] Example within the task\n> > > A **nested** body\n>\n> Ending in the outer callout.';
    const { parent, view, follow, destroy } = mount(source);
    try {
      const headings = () => [...parent.querySelectorAll<HTMLElement>('.wb-callout-head')];
      expect(headings().map(line => line.dataset.callout)).toEqual(['question', 'todo']);
      expect(headings()[0].querySelector('.wb-strong')?.textContent).toBe('question');
      const link = headings()[0].querySelector<HTMLElement>('[data-note="Topic"]')!;
      const outerToggle = headings()[0].querySelector('.wb-callout-disclosure')!;
      expect(link.compareDocumentPosition(outerToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(link.contains(outerToggle)).toBe(false);
      link.click();
      expect(follow).toHaveBeenCalledWith('Topic', undefined);
      expect(outerToggle.getAttribute('aria-expanded')).toBe('true');
      const toggle = headings()[1].querySelector('button')!;
      expect(toggle.getAttribute('aria-description')).toBe('Inner task');
      toggle.focus();
      toggle.click();
      expect(headings().map(line => line.dataset.callout)).toEqual(['question', 'todo', 'example']);
      expect(headings().map(line => line.style.getPropertyValue('--wb-callout-depth'))).toEqual(['0', '1', '2']);
      expect(headings()[1].querySelector('button[aria-expanded=true]')).toBe(toggle);
      expect(toggle).toBe(document.activeElement);
      expect(parent.textContent).toContain('Ending in the outer callout.');
      headings()[0].querySelector('button')!.click();
      expect(headings().map(line => line.dataset.callout)).toEqual(['question']);
      headings()[0].querySelector('button')!.click();
      expect(headings().map(line => line.dataset.callout)).toEqual(['question', 'todo', 'example']);
      expect(view.state.doc.toString()).toBe(source);
    } finally { destroy(); }
  });

  it('reveals a collapsed callout for editing and restores its compact view afterward', () => {
    const source = '# Callouts\n\n> [!Tip]- Folded\n> Body to edit\n\nOutside.';
    const { parent, view, destroy } = mount(source);
    try {
      expect(parent.textContent).not.toContain('Body to edit');
      view.dispatch({ selection: { anchor: source.indexOf('Body to edit') + 1 } });
      expect(parent.textContent).toContain('Body to edit');
      expect(parent.querySelector('.wb-callout-disclosure')?.getAttribute('aria-expanded')).toBe('true');
      view.dispatch({ selection: { anchor: source.indexOf('Outside') } });
      expect(parent.textContent).not.toContain('Body to edit');
      expect(parent.querySelector('.wb-callout-disclosure')?.getAttribute('aria-expanded')).toBe('false');
      expect(view.state.sliceDoc()).toBe(source);
    } finally { destroy(); }
  });

  it('renders math, safe HTML, dividers, tables, highlights, tags, comments and headings without changing bytes', () => {
    const test = mount(sample);
    const { view, parent } = test;
    try {
      expect(parent.querySelectorAll('.wb-rendered-math .katex')).toHaveLength(3);
      expect(parent.querySelectorAll('.wb-math-display .katex-display')).toHaveLength(2);
      expect(parent.querySelectorAll('.wb-rendered-math math')).toHaveLength(3);
      expect(parent.querySelector('hr')).not.toBeNull();
      expect(parent.querySelector('details summary')?.textContent).toBe('More information');
      expect(parent.querySelector('details p')?.textContent).toContain('**Markdown**');
      expect(parent.querySelector('.cm-line .wb-rendered-html kbd')?.textContent).toBe('Esc');
      expect(parent.querySelector('.wb-highlight-green .wb-strong')?.textContent).toBe('highlight');
      expect(parent.querySelector('.wb-tag')?.textContent).toBe('#study/physics');
      expect(parent.textContent).not.toContain('hidden words');
      expect(parent.textContent).not.toContain('A block comment');
      expect(parent.querySelector('.wb-rendered-table th:last-child')?.getAttribute('style')).toContain('right');
      expect(parent.querySelector('.wb-rendered-table td strong')?.textContent).toBe('Alpha');
      expect(parent.querySelector('.wb-rendered-table td .katex')).not.toBeNull();
      expect(parent.querySelector('.wb-rendered-table [data-note]')?.textContent).toBe('See note');
      expect(syntaxTree(view.state).toString()).toContain('SetextHeading1');
      expect(view.state.sliceDoc()).toBe(sample);
    } finally { test.destroy(); }
  });

  it('expands callouts, follows links and footnotes, and reveals block source on demand', () => {
    const markdown = [
      '# Interactions', '', '$$x^2$$', '', '$$y^2$$', '',
      '> [!warning]- Read first', '> This body is collapsed. **Important**.', '',
      'Link: [Vault note](Study/File.md#Topic) or [Website](https://example.test/).', '',
      'A named footnote[^source].', '', '[^source]: A useful reference.',
      '  Continued on its own line.', '', 'End.',
    ].join('\n');
    const test = mount(markdown);
    const { parent, view, follow, openWeb } = test;
    try {
      expect(parent.textContent).not.toContain('This body is collapsed');
      parent.querySelector<HTMLButtonElement>('[aria-label="Expand callout"]')!.click();
      expect(parent.textContent).toContain('This body is collapsed');
      parent.querySelector<HTMLButtonElement>('[aria-label="Collapse callout"]')!.click();
      expect(parent.textContent).not.toContain('This body is collapsed');
      const vaultLink = parent.querySelector<HTMLElement>('[data-note="Study/File.md"]');
      expect(vaultLink).not.toBeNull();
      vaultLink!.click();
      expect(follow).toHaveBeenCalledWith('Study/File.md', 'Topic', true);
      parent.querySelector<HTMLElement>('[data-web-link="https://example.test/"]')!.click();
      expect(openWeb).toHaveBeenCalledWith('https://example.test/');
      parent.querySelector<HTMLButtonElement>('[aria-label="Go to footnote 1"]')!.click();
      expect(view.state.selection.main.head).toBe(markdown.indexOf('[^source]:'));
      parent.querySelector<HTMLButtonElement>('[aria-label="Edit math source"]')!.click();
      expect(view.state.selection.main.head).toBe(markdown.indexOf('$$'));
      expect(parent.querySelectorAll('.wb-rendered-math .katex-display')).toHaveLength(1);
      view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
      expect(parent.querySelector('.wb-rendered, .wb-callout')).toBeNull();
      expect(view.state.sliceDoc()).toBe(markdown);
    } finally { test.destroy(); }
  });

  it('resolves reference links, headings and block IDs and never auto-loads a remote image', () => {
    const markdown = '# Example\n\nSee [this site][docs] and ![Outside](https://example.test/remote.png).\n\n[docs]: https://example.test/\n\nA target paragraph ^target-block\n\nSetext Title\n============';
    const test = mount(markdown);
    try {
      const links = [...test.parent.querySelectorAll<HTMLElement>('[data-web-link]')];
      expect(links.map(link => link.textContent)).toEqual(['this site', 'Outside']);
      expect(test.parent.querySelector('img[src]')).toBeNull();
      expect(test.parent.textContent).not.toContain('^target-block');
      expect(gotoHeading(test.view, '^target-block')).toBe(true);
      expect(test.view.state.selection.main.head).toBe(markdown.indexOf('^target-block'));
      expect(gotoHeading(test.view, 'Setext Title')).toBe(true);
      expect(test.view.state.selection.main.head).toBe(markdown.indexOf('Setext Title'));
      expect(test.view.state.sliceDoc()).toBe(markdown);
    } finally { test.destroy(); }
  });

  it('renders the HTML guide examples without parsing Markdown inside HTML', () => {
    const source = [
      '# HTML guide', '',
      'An <u>underlined</u> result, <s>struck</s>, and <span style="font-family: cursive">a different font</span>.', '',
      '<div class="example">', 'This **will not** be bold and this `will not` be code.', '</div>', '',
      '<table>', '<tr>', '<td>Table content</td>', '</tr>', '</table>', '',
      'Before <!-- hidden inline --> and **bold outside**.', '',
      '<!-- hidden block -->', '',
      '<table>', '', '<tr>', '', '<td>Broken block</td>', '', '</tr>', '', '</table>', '',
      'A **normal paragraph** after the broken block.',
    ].join('\n');
    const test = mount(source);
    try {
      expect(test.parent.querySelector('u')?.textContent).toBe('underlined');
      expect(test.parent.querySelector('s')?.textContent).toBe('struck');
      expect(test.parent.querySelector<HTMLElement>('span[style*="cursive"]')?.style.fontFamily).toBe('cursive');
      const styled = test.parent.querySelector('div.wb-author-html-example');
      expect(styled?.textContent).toContain('**will not** be bold and this `will not` be code.');
      expect(styled?.querySelector('strong, code')).toBeNull();
      expect(test.parent.querySelectorAll('table')).toHaveLength(1);
      expect(test.parent.querySelector('td')?.textContent).toBe('Table content');
      expect(test.parent.textContent).not.toContain('hidden inline');
      expect(test.parent.textContent).not.toContain('hidden block');
      expect(test.parent.textContent).toContain('<table>');
      expect(test.parent.textContent).toContain('normal paragraph');
      expect(test.view.state.sliceDoc()).toBe(source);
    } finally { test.destroy(); }
  });

  it.each([2, 4])('renders attached multiline eqnarray with %i row-break backslashes without changing its source', (slashes) => {
    const equation = String.raw`$$\begin{eqnarray}
t_\text{row hit} &=& \text{CL} + \text{transfer time} ${'\\'.repeat(slashes)}
&=& 9 \,\text{ns} + 4 \,\text{ns} = \boxed{13 \,\text{ns}}
\end{eqnarray}$$`;
    const source = `# Timing\n\n${equation}\n\nAfter the equation.`;
    const test = mount(source);
    try {
      const math = test.parent.querySelector('.wb-math-display');
      expect(math?.querySelector('.katex')).toBeTruthy();
      expect(math?.querySelector('annotation')?.textContent).toBe(equation.slice(2, -2));
      expect(math?.querySelector('.katex-html')?.textContent).toContain('13');
      expect(math?.querySelectorAll('mtr')).toHaveLength(slashes === 2 ? 2 : 3);
      expect(test.parent.textContent).toContain('After the equation.');
      expect(test.view.state.sliceDoc()).toBe(source);
    } finally { test.destroy(); }
  });

  it('also recognizes an attached closing delimiter without an eqnarray', () => {
    const source = '# Timing\n\n$$\n x + y = z$$\n\n$$x +\ny = z\n$$\n\n$$incomplete\n# Next heading\n\n**Still Markdown**';
    const test = mount(source);
    try {
      expect(test.parent.querySelectorAll('.wb-math-display .katex')).toHaveLength(2);
      expect(test.parent.textContent).toContain('$$incomplete');
      expect(syntaxTree(test.view.state).toString().match(/ATXHeading1/g)).toHaveLength(2);
      expect(test.parent.querySelector('.wb-strong')?.textContent).toBe('Still Markdown');
    } finally { test.destroy(); }
  });

  it('renders display math following prose as its own block, without changing the note', () => {
    const source = '# Math after prose\n\nBefore **math**: $$x^2$$ after math.\n\nAnother equation: $$\n' +
      '\\frac{a}{b} = c\n$$ trailing prose.\n\nLast paragraph.';
    const test = mount(source);
    try {
      const widgets = [...test.parent.querySelectorAll('.wb-rendered-math')];
      expect(widgets.map(widget => widget.querySelector('annotation')?.textContent)).toEqual(['x^2', '\\frac{a}{b} = c']);
      for (const widget of widgets) {
        expect(widget.querySelector('.katex-display')).not.toBeNull();
        expect(widget.closest('.cm-line')).toBeNull();
      }
      expect(widgets[0].previousElementSibling?.textContent).toContain('Before math:');
      expect(widgets[0].nextElementSibling?.textContent).toContain('after math.');
      expect(widgets[1].previousElementSibling?.textContent).toContain('Another equation:');
      expect(widgets[1].nextElementSibling?.textContent).toContain('trailing prose.');
      widgets[0].querySelector('button')!.click();
      expect(test.view.state.selection.main.head).toBe(source.indexOf('$$'));
      expect(test.parent.textContent).toContain('$$x^2$$');
      expect(test.view.state.sliceDoc()).toBe(source);
    } finally { test.destroy(); }
  });

  it('does not use escaped or code-span dollars as the start of display math', () => {
    const source = '# Math boundaries\n\nExample `$$raw` and \\$$escaped\n$$\nx + y\n$$\n\nUnfinished: $$z\n\n**Still Markdown**';
    const test = mount(source);
    try {
      const widgets = [...test.parent.querySelectorAll('.wb-rendered-math')];
      expect(widgets.map(widget => widget.querySelector('annotation')?.textContent)).toEqual(['x + y']);
      expect(test.parent.textContent).toContain('$$raw');
      expect(test.parent.textContent).toContain('$$escaped');
      expect(test.parent.textContent).toContain('$$z');
      expect(test.parent.querySelector('.wb-strong')?.textContent).toBe('Still Markdown');
    } finally { test.destroy(); }
  });

  it('leaves escaped dollars, currency, code, and unterminated math as text', () => {
    const markdown = '# Math and currency\n\n\\$x and $5 and $10. `$$raw$$`. Actual $5+3$.\n\n```text\n$no$\n```\n\n$$\n\\frac{not closed';
    const test = mount(markdown);
    try {
      expect(test.parent.querySelectorAll('.wb-rendered-math')).toHaveLength(1);
      expect(test.parent.textContent).toContain('and $5 and $10');
      expect(test.parent.textContent).toContain('$no$');
      expect(test.parent.textContent).toContain('\\frac{not closed');
      expect(test.view.state.sliceDoc()).toBe(markdown);
    } finally { test.destroy(); }
  });

  it('renders malformed formulas as recoverable text and blocks trusted TeX commands', () => {
    const test = mount('# Errors\n\nBad $\\frac{$; unsafe $\\href{https://example.test/}{click}$');
    try {
      expect(test.parent.querySelector('.wb-math-error')?.textContent).toBe('\\frac{');
      expect(test.parent.querySelector('.wb-math a, .wb-math img')).toBeNull();
    } finally { test.destroy(); }
  });

  it('recognizes independent dividers, but not a Setext underline or YAML frontmatter as rules', () => {
    const test = mount('---\nname: Fixture\n---\n\n# Intro\n\n---\n\n_ _ _\n\n***\n\nTitle\n---\n\nDone');
    try {
      expect(test.parent.querySelectorAll('hr')).toHaveLength(3);
      expect(syntaxTree(test.view.state).toString()).toContain('SetextHeading2');
      expect(test.parent.textContent).not.toContain('name: Fixture');
    } finally { test.destroy(); }
  });
});

it('reconstructs allowlisted HTML without executing markup, requesting resources, or accepting app data attributes', () => {
  const root = document.createElement('div');
  root.append(renderSafeHtml(document, `
    <script>alert('not permitted')</script><style>body{display:none}</style><iframe src="https://example.test/"></iframe>
    <img src="https://example.test/" onerror="alert(1)"><svg><a href="javascript:alert(1)"><text>SVG</text></a></svg>
    <p id="victim" style="color:red" data-note="forged" onclick="alert(1)"><u>safe</u>&nbsp;<a href="jav&#97;script:alert(1)">bad</a><a href="https://example.test/">good</a></p>
    <details open><summary>Look</summary><table><tr><th scope="col">Label</th><td colspan="2">Data</td></tr></table></details>
  `));
  expect(root.querySelector('script, style, iframe, img, svg, [src], [onerror], [onclick], [href], [id], [data-note], [style]')).toBeNull();
  expect(root.querySelector('u')?.textContent).toBe('safe');
  expect(root.querySelectorAll('[data-web-link]')).toHaveLength(1);
  expect(root.querySelector('[data-web-link]')?.textContent).toBe('good');
  expect(root.querySelector('details[open] td[colspan="2"]')?.textContent).toBe('Data');
});

it('allows only local typography and formatting on reconstructed note HTML', () => {
  const root = document.createElement('div');
  const html = `<span class="example cm-editor a:b" style="font-family: cursive; color: red; background-image: url(https://example.test/a); position:fixed; z-index:999; font-size: 9999px; --leak: url(https://example.test/b)" id="fake" onclick="alert(1)">Example</span>`;
  root.append(renderSafeHtml(document, html, { noteFormatting: true }));
  const span = root.querySelector('span')!;
  expect(span.className).toBe('wb-author-html-example wb-author-html-cm-editor');
  expect(span.style.fontFamily).toBe('cursive');
  expect(span.style.color).toBe('red');
  expect(span.style.cssText).not.toMatch(/url|position|z-index|--leak|font-size/);
  expect(span.matches('[onclick], [id], .cm-editor')).toBe(false);
  const external = renderSafeHtml(document, html).querySelector('span')!;
  expect(external.getAttributeNames()).toEqual([]);
});

it('scopes opt-in snippets to note HTML classes and drops unsupported CSS', () => {
  expect(htmlSnippet(document, `/* local */ .example, div.notice { color: teal; font-weight: bold; position: absolute; background-image: url(https://example.test/); } body, .cm-editor > span {color: red;}`)).toBe('.wb-author-html-example, div.wb-author-html-notice { color: teal; font-weight: bold; }\n');
  expect(htmlSnippet(document, '@import url(https://example.test/); .example { color: teal; }')).toBe('');
  expect(htmlSnippet(document, '@media all { .example { color: teal; } }')).toBe('');
  expect(htmlSnippet(document, '.example { color: var(--untrusted); font-family: "}; body { color: red"; }')).toBe('');
});
