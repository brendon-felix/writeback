// @vitest-environment jsdom
import { undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCM, Vim } from '@replit/codemirror-vim';
import { newEditorState, previewMode, sourceDisplay } from './editor';
import type { NoteSummary } from './native';
import { wikiCatalog, wikiContext, wikiResolver } from './wiki-links';
import { linkAt, livePreview } from './preview';

const fixture = '# Heading\n\nKeep **bold**, and [[course|shown alias]] follows.\n\n- [ ] A task\n';
const hooks = { onUpdate() {}, follow: vi.fn() };
let editor: EditorView | undefined;
afterEach(() => { editor?.destroy(); editor = undefined; document.body.replaceChildren(); });

function setup(text = fixture, anchor = 0, live = true) {
  editor = new EditorView({ state: newEditorState(text, { anchor, head: anchor }, live, false, hooks), parent: document.body });
  return editor;
}

describe('one-document Live Preview', () => {
  it.each(['\n', '\r\n'])('hides properties in Live Preview without changing their bytes (%j)', separator => {
    const text = ['---', 'aliases:', '  - Test alias', '---', '# Visible heading', '', 'Visible paragraph'].join(separator);
    const view = setup(text);
    expect(view.contentDOM.textContent).not.toContain('Test alias');
    expect(view.contentDOM.querySelector('.wb-heading')?.textContent).toContain('Visible heading');
    const body = view.state.doc.line(5).from;
    expect(view.state.selection.main.head).toBe(body);
    view.dispatch({ changes: { from: body - 1, to: body }, userEvent: 'delete.backward' });
    expect(view.state.sliceDoc()).toBe(text);
    view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
    expect(view.state.selection.main.from).toBe(body);
    view.dispatch({ effects: previewMode.reconfigure([]) });
    expect(view.contentDOM.textContent).toContain('Test alias');
    view.dispatch({ selection: { anchor: view.state.doc.line(2).from } });
    view.dispatch({ effects: previewMode.reconfigure(livePreview) });
    expect(view.state.selection.main.head).toBe(view.state.doc.line(5).from);
    expect(view.state.sliceDoc()).toBe(text);
  });

  it.each(['---\nOrdinary text\n---\n', '---\ntags: unfinished\n', 'Text\n\n---\ntags: body\n---'])('leaves non-frontmatter text visible (%j)', text => {
    const view = setup(text);
    expect(view.contentDOM.textContent).toContain(text.split('\n').find(line => /Ordinary|tags:/.test(line)));
  });

  it('reveals the touched bold or link independently, without changing the document', () => {
    const view = setup();
    expect(view.contentDOM.textContent).toContain('Keep bold, and shown alias follows.');
    const bold = fixture.indexOf('bold') + 1;
    view.dispatch({ selection: { anchor: bold } });
    expect(view.contentDOM.textContent).toContain('Keep **bold**, and shown alias follows.');
    const alias = fixture.indexOf('shown') + 1;
    view.dispatch({ selection: { anchor: alias } });
    expect(view.contentDOM.textContent).toContain('Keep bold, and [[course|shown alias]] follows.');
    expect(linkAt(view.state, alias)?.id).toBe('course');
    view.dispatch({ selection: { anchor: 0 } });
    expect(view.contentDOM.textContent).toContain('Keep bold, and shown alias follows.');
    expect(view.state.sliceDoc()).toBe(fixture);
  });

  it('dims missing and unfinished wikilinks without hiding draft syntax or changing bytes', () => {
    const note = (id: string, path: string): NoteSummary => ({ id, path, title: path, group: 'Workspace', modifiedMs: 0 });
    const notes = [note('source', 'Projects/Source.md'), note('there', 'Projects/There.md')];
    const text = '# Here\n\n[[There#Section|alias]] [[Missing]] [[#Here]] [[There|]]\n\n[[still typing\n\n`[[literal`\n\n| Note |\n| --- |\n| [[Missing]] |';
    const context = (items: NoteSummary[]) => wikiContext.of({ source: 'source', resolve: wikiResolver(items, true) });
    const view = setup(text);
    view.dispatch({ effects: wikiCatalog.reconfigure(context(notes)) });
    const faded = () => [...view.contentDOM.querySelectorAll('.wb-wiki-unresolved')].map(span => span.textContent);
    expect(faded()).toEqual(['Missing', '[[There|]]', '[[still typing', 'Missing']);
    expect(view.contentDOM.querySelector('[data-note="There"]')?.textContent).toBe('alias');
    expect(view.contentDOM.querySelector('[data-note=""][data-heading="Here"]')?.classList.contains('wb-wiki-unresolved')).toBe(false);
    expect(view.contentDOM.querySelectorAll('[data-note="still typing"]')).toHaveLength(0);
    const markup = text.indexOf('[[Missing]]') + 4;
    view.dispatch({ selection: { anchor: markup } });
    expect(faded()).toContain('[[Missing]]');
    view.dispatch({ selection: { anchor: 0 }, effects: wikiCatalog.reconfigure(context([...notes, note('added', 'Missing.md')])) });
    expect(faded()).toEqual(['[[There|]]', '[[still typing']);
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    expect(faded()).toEqual(['[[There|]]', '[[still typing']);
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('resolves an explicit path or a unique name, favoring a note in the source folder', () => {
    const note = (id: string, path: string): NoteSummary => ({ id, path, title: path, group: 'Workspace', modifiedMs: 0 });
    const resolve = wikiResolver([note('source', 'Projects/Source.md'), note('local', 'Projects/Shared.md'), note('archive', 'Archive/Shared.markdown'), note('root', 'Root.md')], true);
    expect(resolve('Shared', 'source')).toBe('local');
    expect(resolve('Shared', 'root')).toBeUndefined();
    expect(resolve('Archive/Shared', 'source')).toBe('archive');
    expect(resolve('../Archive/Shared', 'source')).toBe('archive');
    expect(resolve('/Shared', 'source')).toBeUndefined();
    expect(resolve('../../Root', 'source')).toBeUndefined();
  });

  it('opens a rendered heading link with a click and offers link context actions', () => {
    const linkMenu = vi.fn();
    const follow = vi.fn();
    const text = '# Heading\n\n[[course#Next step|continue]]';
    editor = new EditorView({ state: newEditorState(text, { anchor: 0, head: 0 }, true, true, { ...hooks, follow, linkMenu }), parent: document.body });
    const link = editor.contentDOM.querySelector<HTMLElement>('[role=link]')!;
    const pointer = (type: string, options: MouseEventInit = {}) => new MouseEvent(type, { bubbles: true, cancelable: true, ...options });
    const down = pointer('mousedown');
    link.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(follow).not.toHaveBeenCalled();
    link.dispatchEvent(pointer('click', { shiftKey: true }));
    expect(follow).not.toHaveBeenCalled();
    link.click();
    expect(follow).toHaveBeenCalledWith('course', 'Next step');
    const context = pointer('contextmenu', { button: 2 });
    link.dispatchEvent(context);
    expect(context.defaultPrevented).toBe(true);
    expect(linkMenu).toHaveBeenCalledWith(context, 'course', 'Next step');
    expect(editor.state.sliceDoc()).toBe(text);
  });

  it('folds subsections only up to the next heading of the same or higher level', () => {
    const text = '# Chapter\nIntro paragraph\n\n## Section\nNested paragraph\n\n### Detail\nDeep paragraph\n\n## Peer\nPeer paragraph\n\n# Next chapter\nOutside paragraph';
    const view = setup(text);
    const fold = (label: string) => [...view.contentDOM.querySelectorAll<HTMLButtonElement>('.wb-heading-fold')]
      .find(button => button.closest('.cm-line')?.textContent?.trim().replace(/^#+\s+/, '').startsWith(label))!;
    fold('Section').click();
    expect(view.contentDOM.textContent).not.toContain('Deep paragraph');
    expect(view.contentDOM.textContent).toContain('Peer paragraph');
    fold('Chapter').click();
    expect(view.contentDOM.textContent).not.toContain('Peer paragraph');
    expect(view.contentDOM.textContent).toContain('Outside paragraph');
    fold('Chapter').click();
    expect(view.contentDOM.textContent).toContain('Peer paragraph');
    expect(view.contentDOM.textContent).not.toContain('Nested paragraph');
    fold('Section').click();
    expect(view.contentDOM.textContent).toContain('Nested paragraph');
    expect(view.state.sliceDoc()).toBe(text);
  });

  it.each(['Body\n', ''])('folds all blank lines before the next peer (%j)', body => {
    const text = `## First\n${body}\n  \n\t\n## Second\nVisible`;
    const view = setup(text);
    const first = view.contentDOM.querySelector<HTMLButtonElement>('.wb-heading-fold')!;
    first.click();
    const lines = [...view.contentDOM.querySelectorAll('.cm-line')].map(line => line.textContent?.trim());
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('First');
    expect(lines[1]).toContain('Second');
    expect(lines[2]).toBe('Visible');
    first.click();
    expect(view.contentDOM.querySelectorAll('.cm-line')).toHaveLength(view.state.doc.lines);
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('folds Setext headings without hiding the underline or the next peer', () => {
    const text = 'Section\n-------\n\nSection body\n\n## Peer\nPeer body';
    const view = setup(text, text.length);
    view.contentDOM.querySelector<HTMLButtonElement>('.wb-heading-fold')!.click();
    expect(view.contentDOM.textContent).toContain('-------');
    expect(view.contentDOM.textContent).not.toContain('Section body');
    expect(view.contentDOM.textContent).toContain('Peer body');
  });

  it('uses the same selection and undo history in Source', () => {
    const view = setup();
    const from = fixture.indexOf('bold');
    const to = fixture.indexOf(']]') + 2;
    view.dispatch({ selection: { anchor: to, head: from } });
    view.dispatch({ effects: previewMode.reconfigure([]) });
    expect(view.contentDOM.textContent).toContain('[[course|shown alias]]');
    expect(view.state.selection.main).toMatchObject({ anchor: to, head: from });
    view.dispatch({ changes: { from, to: from + 4, insert: 'strong' }, userEvent: 'input' });
    view.dispatch({ effects: previewMode.reconfigure(livePreview) });
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(fixture);
  });

  it('toggles a rendered task as a single undoable Markdown edit', () => {
    const view = setup();
    const checkbox = view.contentDOM.querySelector<HTMLButtonElement>('.wb-checkbox');
    expect(checkbox?.getAttribute('aria-checked')).toBe('false');
    checkbox?.focus();
    checkbox?.click();
    expect(view.state.sliceDoc()).toBe(fixture.replace('[ ]', '[x]'));
    expect(view.contentDOM.querySelector('.wb-checkbox')).toBe(checkbox);
    expect(document.activeElement).toBe(checkbox);
    expect(checkbox?.getAttribute('aria-checked')).toBe('true');
    expect(undo(view)).toBe(true);
    expect(view.state.sliceDoc()).toBe(fixture);
    expect(checkbox?.getAttribute('aria-checked')).toBe('false');
  });

  it('renders alternate task states by their exact marker and preserves the Markdown', () => {
    const text = 'Intro [?] literal\n\n- [/] Active\n  - [-] Canceled\n  - [!] Important\n- [i] Info\n- [I] Idea\n- [X] Done\n- [z] Unknown\n- [!]no separator\n\n```md\n- [?] Not a task\n```';
    const view = setup(text);
    const widgets = [...view.contentDOM.querySelectorAll('.wb-checkbox')];
    expect(widgets.map(widget => widget.getAttribute('aria-label'))).toEqual([
      'Markdown task: In progress', 'Markdown task: Canceled', 'Markdown task: Important',
      'Markdown task: Information', 'Markdown task: Idea', 'Markdown task: Done',
    ]);
    expect(widgets[5].getAttribute('aria-checked')).toBe('true');
    expect(widgets[0].hasAttribute('aria-checked')).toBe(false);
    expect(view.contentDOM.textContent).toContain('[z] Unknown');
    expect(view.contentDOM.textContent).toContain('Intro [?] literal');
    const marker = text.indexOf('[/]');
    view.dispatch({ selection: { anchor: marker + 1 } });
    expect(view.contentDOM.textContent).toContain('[/]');
    view.dispatch({ effects: previewMode.reconfigure([]) });
    expect(view.contentDOM.querySelector('.wb-checkbox')).toBeNull();
    expect(view.state.sliceDoc()).toBe(text);
  });

  it('runs normal-mode operations on Markdown, not its projected text', () => {
    const text = 'keep **bold** after\n';
    const start = text.indexOf('bold');
    editor = new EditorView({ state: newEditorState(text, { anchor: start, head: start }, true, true, hooks), parent: document.body });
    const cm = getCM(editor)!;
    expect(cm).not.toBeNull();
    Vim.handleKey(cm, 'd', 'user');
    Vim.handleKey(cm, 'i', 'user');
    Vim.handleKey(cm, 'w', 'user');
    expect(editor.state.sliceDoc()).toBe('keep **** after\n');
    Vim.handleKey(cm, 'u', 'user');
    expect(editor.state.sliceDoc()).toBe(text);
  });

  it('retains CRLF and Unicode on serialization', () => {
    const text = '# Café 👩🏽‍💻\r\n\r\nA note.\r\n';
    const view = setup(text);
    expect(view.state.sliceDoc()).toBe(text);
    view.dispatch({ changes: { from: 2, insert: 'A ' } });
    expect(view.state.sliceDoc()).toBe('# A Café 👩🏽‍💻\r\n\r\nA note.\r\n');
  });
});
