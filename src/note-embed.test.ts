// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { newEditorState, previewMode, sourceDisplay } from './editor';
import { refreshEmbeddedNote } from './note-embed';
import { wikiResolver } from './wiki-links';

// jsdom does not implement Range geometry, which CodeMirror queries on frames
// between the async attachment read and the subsequent test assertions.
const rects = Object.getOwnPropertyDescriptor(Range.prototype, 'getClientRects');
beforeAll(() => { if (!rects) Object.defineProperty(Range.prototype, 'getClientRects', { value: () => [], configurable: true }); });
afterAll(() => { if (!rects) Reflect.deleteProperty(Range.prototype, 'getClientRects'); });

it('previews whole notes, sections, and structured blocks without changing either source', async () => {
  const source = '# Host\n\n![[Target]]\n\n![[Target#Top#Child]]\n\n![[Target#^list]]\n\nHost paragraph ^local\n\n![[#^local]]\n\n![[No note]]';
  let target = '---\ntags: private-property\n---\n\n# Top\n\nIntro text.\n\n## Child\n\n**A bold section.** [[Neighbor]]\n\n- One item\n- Two items\n\n^list\n\n## Sibling\n\nOutside this excerpt.\n\n![[Host]]';
  const read = vi.fn(async (id: string) => id === 'host' ? '![[Target]]' : target);
  const open = vi.fn(), follow = vi.fn();
  const resolve = wikiResolver([
    { id: 'host', title: 'Host', path: 'Host.md', group: 'Workspace', modifiedMs: 0 },
    { id: 'target', title: 'Target', path: 'Folder/Target.md', group: 'Workspace', modifiedMs: 0 },
    { id: 'neighbor', title: 'Neighbor', path: 'Folder/Neighbor.md', group: 'Workspace', modifiedMs: 0 },
  ], true);
  const view = new EditorView({ parent: document.body, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, {
    onUpdate() {}, follow: open, wiki: { resolve, source: 'host' }, embeds: { read, follow },
  }) });
  try {
    const bodies = () => [...view.dom.querySelectorAll('.wb-note-embed-body')].filter(body => !body.parentElement?.parentElement?.closest('.wb-note-embed-body'));
    await vi.waitFor(() => expect(bodies().filter(body => body.querySelector(':scope > .cm-editor'))).toHaveLength(4));
    const [whole, section, block, local, missing] = bodies();
    expect(whole.textContent).toContain('Outside this excerpt.');
    expect(whole.textContent).not.toContain('private-property');
    await vi.waitFor(() => expect(whole.textContent).toContain('Circular note embed.'));
    expect(section.querySelector('.wb-strong')?.textContent).toBe('A bold section.');
    expect(section.textContent).not.toContain('Outside this excerpt.');
    expect(section.querySelector('.cm-content')?.getAttribute('contenteditable')).toBe('false');
    expect(block.textContent).toContain('Two items');
    expect(block.textContent).not.toContain('^list');
    expect(block.textContent).not.toContain('Intro text');
    expect(local.textContent).toBe('Host paragraph');
    expect(missing.textContent).toBe('No unique note found.');
    expect(read).toHaveBeenCalledTimes(4);
    section.querySelector<HTMLElement>('[data-note="Neighbor"]')?.click();
    expect(follow).toHaveBeenCalledWith('target', 'Neighbor', undefined, undefined, undefined);
    section.querySelector('[data-note="Neighbor"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(follow).toHaveBeenLastCalledWith('target', 'Neighbor', undefined, true, false);
    expect([...section.parentElement!.children]).toEqual([section]);
    expect(section.parentElement?.getAttribute('aria-label')).toBe('Embedded note: Target#Top#Child');
    expect(section.parentElement?.textContent).not.toContain('Target#Top#Child');
    const sectionAt = source.indexOf('![[Target#Top#Child]]');
    view.dispatch({ selection: { anchor: sectionAt + 2 } });
    view.focus();
    view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', [/Mac/.test(navigator.platform) ? 'metaKey' : 'ctrlKey']: true, bubbles: true, cancelable: true }));
    expect(open).toHaveBeenCalledWith('Target', 'Top#Child', false, true);
    view.dispatch({ selection: { anchor: 0 } });
    target = target.replace('A bold section.', 'Updated section.');
    view.dispatch({ effects: refreshEmbeddedNote.of('target') });
    await vi.waitFor(() => expect(bodies()[1].textContent).toContain('Updated section.'));
    const at = source.indexOf('![[Target#^list]]');
    view.dispatch({ selection: { anchor: at + 2 } });
    expect([...view.dom.querySelectorAll('.wb-wiki-source')].map(node => node.textContent)).toContain('![[Target#^list]]');
    view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
    expect(view.dom.querySelector('.wb-note-embed')).toBeNull();
    expect(view.state.sliceDoc()).toBe(source);
  } finally { view.destroy(); }
});

it('numbers inline footnotes in order with named ones and reveals their formatted content on demand', () => {
  const source = '# Footnotes\n\nOne[^a]. Two ^[A **bold** note with [a link](https://example.test/)]. Again[^a].\n\n[^a]: A named note.';
  const view = new EditorView({ parent: document.body, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
  try {
    const toggle = view.dom.querySelector<HTMLButtonElement>('.wb-inline-footnote-toggle')!;
    const body = view.dom.querySelector<HTMLElement>('.wb-inline-footnote-body')!;
    expect(toggle.textContent).toBe('2');
    expect(body.hidden).toBe(true);
    toggle.click();
    expect(body.hidden).toBe(false);
    expect(body.querySelector('strong')?.textContent).toBe('bold');
    expect(body.querySelector('[data-web-link]')).not.toBeNull();
    expect([...view.dom.querySelectorAll('.wb-rendered-footnote button')].map(button => button.textContent)).toEqual(['1', '1']);
    expect(view.state.sliceDoc()).toBe(source);
  } finally { view.destroy(); }
});
