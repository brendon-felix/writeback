// @vitest-environment jsdom
import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { foldedRanges } from '@codemirror/language';
import { afterEach, expect, it } from 'vitest';
import { newEditorState } from './editor';
import { editorPaletteCommands } from './editor-palette-commands';

let view: EditorView;
afterEach(() => view?.destroy());

function open(doc: string, anchor = 0, head = anchor, live = false, readOnly = false, modal = false) {
  view?.destroy();
  view = new EditorView({ state: newEditorState(doc, { anchor, head }, live, modal, { onUpdate() {}, follow() {}, readOnly }) });
  return view;
}
function run(id: string) {
  const command = editorPaletteCommands(view).find(command => command.id === `editor:${id}`);
  expect(command, id).toBeDefined();
  command!.run();
}
const text = () => view.state.sliceDoc();
const main = () => view.state.selection.main;
const selected = () => view.state.doc.sliceString(main().from, main().to);

it('clears inline formatting without flattening links or unrelated markup', () => {
  const source = '**Bold** and ==🔵color==, [[Note|*label*]].';
  open(source, 0, source.length);
  run('clear-formatting');
  expect(text()).toBe('Bold and color, [[Note|*label*]].');
  run('undo');
  expect(text()).toBe(source);
});

it('converts list types, toggles tasks, and leaves callouts and tables alone', () => {
  open('Apple\nPear', 0, 10);
  run('toggle-bullet-list');
  expect(text()).toBe('- Apple\n- Pear');
  run('cycle-list-checklist');
  expect(text()).toBe('- [ ] Apple\n- [ ] Pear');
  run('toggle-checklist-status');
  expect(text()).toBe('- [x] Apple\n- [x] Pear');
  run('toggle-numbered-list');
  expect(text()).toBe('1. [x] Apple\n2. [x] Pear');
  const callout = '> [!note]\n> Keep this callout';
  open(callout, 0, callout.length);
  run('toggle-blockquote');
  expect(text()).toBe(callout);
  const table = '| A |\n| --- |\n| a |';
  open(table, 0, table.length);
  run('toggle-bullet-list');
  expect(text()).toBe(table);
});

it('deletes only the targeted plain paragraph', () => {
  open('# Title\n\nFirst line\ncontinuation\n\nKeep this', 16);
  run('delete-paragraph');
  expect(text()).toBe('# Title\n\n\nKeep this');
});

it('cuts whole lines only after a successful clipboard write', async () => {
  open('One\nTwo\nThree', 5);
  document.body.append(view.dom);
  let clipboard = '';
  let failed = false;
  const commands = (reject: boolean) => editorPaletteCommands(view, {
    async write(text) { if (reject) throw Error('Clipboard blocked'); clipboard = text; },
    error() { failed = true; },
  });
  commands(true).find(command => command.id === 'editor:cut-lines')!.run();
  await Promise.resolve();
  await Promise.resolve();
  expect(failed).toBe(true);
  expect(text()).toBe('One\nTwo\nThree');
  commands(false).find(command => command.id === 'editor:cut-lines')!.run();
  await Promise.resolve();
  expect(clipboard).toBe('Two\n');
  expect(text()).toBe('One\nThree');
  run('undo');
  expect(text()).toBe('One\nTwo\nThree');
});

it('toggles formatting on multiple selections in one undo step and preserves direction and main index', () => {
  open('alpha and beta');
  const selection = EditorSelection.create([EditorSelection.range(5, 0), EditorSelection.range(10, 14)], 1);
  view.dispatch({ selection });
  run('toggle-bold');
  expect(text()).toBe('**alpha** and **beta**');
  expect(view.state.selection.ranges.map(r => [r.anchor, r.head])).toEqual([[7, 2], [16, 20]]);
  expect(view.state.selection.mainIndex).toBe(1);
  run('toggle-bold');
  expect(text()).toBe('alpha and beta');
  expect(view.state.selection.eq(selection)).toBe(true);
  run('undo');
  expect(text()).toBe('**alpha** and **beta**');
  run('undo');
  expect(text()).toBe('alpha and beta');
  expect(view.state.selection.eq(selection)).toBe(true);
  run('redo');
  expect(text()).toBe('**alpha** and **beta**');
});

it.each([
  ['toggle-italics', '*text*'], ['toggle-strikethrough', '~~text~~'], ['toggle-highlight', '==text=='],
  ['toggle-comments', '%%text%%'], ['toggle-inline-math', '$text$'], ['toggle-code', '`text`'],
])('wraps and unwraps selected content with %s', (id, wrapped) => {
  open('say text now', 4, 8);
  run(id);
  expect(text()).toBe(`say ${wrapped} now`);
  expect(selected()).toBe('text');
  run(id);
  expect(text()).toBe('say text now');
  expect(selected()).toBe('text');
});

it('puts an empty caret inside an inline pair and can remove the pair again', () => {
  open('word', 4);
  run('toggle-bold');
  expect(text()).toBe('word****');
  expect(main().head).toBe(6);
  run('toggle-bold');
  expect(text()).toBe('word');
  expect(main().head).toBe(4);
});

it('recolors a square highlight instead of nesting it and removes the matching color at the caret', () => {
  open('==🟥sample==', 7);
  run('toggle-highlight-blue');
  expect(text()).toBe('==🔵sample==');
  expect(main().head).toBe(7);
  run('toggle-highlight-blue');
  expect(text()).toBe('sample');
  expect(main().head).toBe(3);
});

it('chooses a longer inline code delimiter for literal backticks and round-trips', () => {
  open('x `a``', 2, 6);
  run('toggle-code');
  expect(text()).toBe('x ``` `a`` ```');
  expect(selected()).toBe('`a``');
  run('toggle-code');
  expect(text()).toBe('x `a``');
});

it('sets and adjusts heading levels without double-prefixing selected lines', () => {
  const source = '# One #\nTwo\nThree';
  open(source, source.indexOf('Three') - 1, 0);
  run('set-heading-2');
  expect(text()).toBe('## One #\n## Two\nThree');
  expect(main().anchor).toBe(text().indexOf('Three') - 1);
  expect(main().head).toBe(0);
  run('decrease-heading');
  expect(text()).toBe('# One #\n# Two\nThree');
  run('set-heading-0');
  expect(text()).toBe('One\nTwo\nThree');
  open('Title\n=====\n\nBody', 2);
  run('set-heading-3');
  expect(text()).toBe('### Title\n\nBody');
  expect(main().head).toBe(6);
});

function headingKey(level: number, extra: KeyboardEventInit = {}) {
  const mac = /Mac/.test(navigator.platform);
  const event = new KeyboardEvent('keydown', { key: String(level), code: `Digit${level}`, metaKey: mac, ctrlKey: !mac,
    bubbles: true, cancelable: true, ...extra });
  view.contentDOM.dispatchEvent(event);
  return event.defaultPrevented;
}

it.each([false, true])('sets H1–H6 and clears headings on every selected line with the keyboard (Vim: %s)', modal => {
  const source = 'One\n## Two\nThree\nKeep this';
  open(source, source.indexOf('Three'), 1, modal, false, modal);
  for (let level = 1; level <= 6; level++) {
    const prefix = '#'.repeat(level) + ' ';
    expect(headingKey(level)).toBe(true);
    expect(text()).toBe(`${prefix}One\n${prefix}Two\n${prefix}Three\nKeep this`);
    expect(main().anchor).toBe(text().indexOf(prefix + 'Three'));
    expect(main().head).toBe(prefix.length + 1);
  }
  expect(headingKey(6)).toBe(true); // Applying the same level is not a toggle.
  expect(headingKey(0)).toBe(true);
  expect(text()).toBe('One\nTwo\nThree\nKeep this');
  run('undo');
  expect(text()).toBe('###### One\n###### Two\n###### Three\nKeep this');
});

it('applies heading shortcuts to distinct lines under multiple carets without modifying protected or read-only text', () => {
  open('One\nTwo\nThree');
  view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(0), EditorSelection.cursor(2), EditorSelection.cursor(9)], 2) });
  expect(headingKey(3)).toBe(true);
  expect(text()).toBe('### One\nTwo\n### Three');
  expect(view.state.selection.ranges.map(range => range.head)).toEqual([4, 6, 17]);
  expect(view.state.selection.mainIndex).toBe(2);
  expect(headingKey(0)).toBe(true);
  expect(text()).toBe('One\nTwo\nThree');
  expect(headingKey(1, { altKey: true })).toBe(false);
  expect(text()).toBe('One\nTwo\nThree');
  const fenced = 'Outside\n```md\n## Literal\n```';
  open(fenced, 0, fenced.indexOf('```'));
  headingKey(2);
  expect(text()).toBe(fenced);
  open(fenced, fenced.indexOf('Literal'));
  headingKey(0);
  expect(text()).toBe(fenced);
  open('## Read only', 3, 3, true, true);
  headingKey(0);
  expect(text()).toBe('## Read only');
});

it('wraps and unwraps a multiline Obsidian comment', () => {
  open('first\nsecond', 0, 12);
  run('toggle-comments');
  expect(text()).toBe('%%\nfirst\nsecond\n%%');
  expect(selected()).toBe('first\nsecond');
  run('toggle-comments');
  expect(text()).toBe('first\nsecond');
  expect(selected()).toBe('first\nsecond');
});

it('inserts a relative heading using the nearest preceding section', () => {
  const source = '# Root\n\n## Section\n\nParagraph\n\nNext';
  open(source, source.indexOf('Paragraph') + 2);
  run('insert-heading-deeper');
  expect(text()).toBe('# Root\n\n## Section\n\nParagraph\n\n### \n\nNext');
  expect(main().head).toBe(text().indexOf('### ') + 4);
});

it.each([false, true])('does not rewrite YAML or fenced code (live = %s)', live => {
  const source = '---\ntitle: Note\n---\n\nBody\n~~~md\n# literal\n~~~\nAfter';
  open(source, source.indexOf('literal') + 2, undefined, live);
  for (const id of ['toggle-bold', 'set-heading-2', 'insert-callout', 'delete-line']) run(id);
  expect(text()).toBe(source);
  view.dispatch({ selection: EditorSelection.cursor(source.indexOf('Body')) });
  run('swap-line-down');
  expect(text()).toBe(source);
  run('set-heading-2');
  expect(text()).toContain('\n\n## Body\n~~~');
  if (!live) {
    view.dispatch({ selection: EditorSelection.cursor(source.indexOf('title')) });
    for (const id of ['toggle-bold', 'set-heading-1', 'insert-table', 'swap-line-up']) run(id);
    expect(text().startsWith('---\ntitle: Note\n---\n')).toBe(true);
  }
});

it('leaves mixed protected and unprotected selections unchanged', () => {
  const source = 'One\n\n```\ntext\n```';
  open(source, 0, source.length);
  run('set-heading-2');
  run('insert-code-block');
  run('duplicate-lines');
  expect(text()).toBe(source);
});

it('chooses a fence longer than backticks in a code block selection', () => {
  open('a ``` b', 0, 7);
  run('insert-code-block');
  expect(text()).toBe('````\na ``` b\n````');
  expect(selected()).toBe('a ``` b');
});

it('inserts a block with CRLF line separators and selects its editable body', () => {
  open('Intro\r\nformula\r\nNext', 6, 13);
  run('insert-mathblock');
  expect(text()).toBe('Intro\r\n\r\n$$\r\nformula\r\n$$\r\n\r\nNext');
  expect(selected()).toBe('formula');
  run('undo');
  expect(text()).toBe('Intro\r\nformula\r\nNext');
  expect(selected()).toBe('formula');
});

it('inserts block and inline snippets without overwriting surrounding text', () => {
  open('Intro', 1);
  run('insert-table');
  expect(text()).toBe('Intro\n\n| Column 1 | Column 2 |\n| --- | --- |\n|  |  |');
  expect(selected()).toBe('Column 1');
  run('undo');
  run('insert-horizontal-rule');
  expect(text()).toBe('Intro\n\n---\n');
  expect(main().head).toBe(text().length);

  open('a + b', 2, 3);
  run('insert-callout');
  expect(text()).toBe('a \n\n> [!note]\n> +\n\n b');
  expect(selected()).toBe('+');

  open('sentence', 8);
  run('insert-tag');
  expect(text()).toBe('sentence #tag');
  expect(selected()).toBe('tag');
  open('a [reference]', 2, 13);
  run('insert-footnote');
  expect(text()).toBe('a ^[\\[reference\\]]');
  expect(selected()).toBe('\\[reference\\]');
});

it('indents and unindents the whole list item, including its continuation and children', () => {
  const source = '- parent\n- child\n  continuation\n  - grandchild\n- sibling';
  open(source, source.indexOf('child'));
  run('indent-list');
  expect(text()).toBe('- parent\n  - child\n    continuation\n    - grandchild\n- sibling');
  expect(main().head).toBe(text().indexOf('child'));
  run('unindent-list');
  expect(text()).toBe(source);
});

it('nests selected ordered siblings together at the parent content column', () => {
  const source = '9. parent\n10. first\n11. second';
  open(source, source.indexOf('10.'), source.length);
  run('indent-list');
  expect(text()).toBe('9. parent\n   1. first\n   2. second');
});

it('dispatches stock line, selection and folding commands', () => {
  open('# Section\nfirst\nsecond', 11);
  run('fold-all');
  expect(foldedRanges(view.state).size).toBe(1);
  run('unfold-all');
  expect(foldedRanges(view.state).size).toBe(0);
  run('swap-line-down');
  expect(text()).toBe('# Section\nsecond\nfirst');
  run('select-lines');
  expect(selected()).toBe('first');
});

it('omits mutations in read-only views', () => {
  open('read only', 0, 0, false, true);
  const ids = editorPaletteCommands(view).map(command => command.id);
  expect(ids).toContain('editor:select-lines');
  expect(ids).not.toContain('editor:toggle-bold');
  expect(ids).not.toContain('editor:undo');
});
