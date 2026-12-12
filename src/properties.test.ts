// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { EditorView } from '@codemirror/view';
import { undo, redo } from '@codemirror/commands';
import { newEditorState } from './editor';
import { changeProperty, readProperties } from './properties';
import type { PropertyInput } from './properties';
import { propertyControls, propertyDisplay, propertyTypes, propertyView, startPropertyDraft, updateProperty } from './property-preview';
import { htmlSnippet } from './html-style';

const sample = `---\n# metadata\ntitle: A New Hope # keep\nrelated: "[[Episode IV]]"\ncast:\n  - Mark Hamill\n  - 77\nyear: 1977\nlength: 2.25\nfavorite: true\nreply: false\nlast: # unset\nrelease: 2020-08-21\ntime: 2020-08-21T10:30:00\ntags: [personal, draft]\naliases: [Star Wars]\ncssclasses: [special]\n---\n\n# Note\nBody.`;
const apply = (source: string, previous: string | undefined, edit?: PropertyInput) => {
  const result = changeProperty(source, previous, edit);
  if ('error' in result) throw Error(result.error);
  const { from, to, insert } = result.change;
  return source.slice(0, from) + insert + source.slice(to);
};

describe('Obsidian properties', () => {
  it('reads the seven types, default lists, literal links and explicitly assigned empty values', () => {
    const { rows, error } = readProperties(sample, { last: 'checkbox' });
    expect(error).toBeUndefined();
    expect(rows.map(p => [p.name, p.type, p.value])).toEqual([
      ['title', 'text', 'A New Hope'], ['related', 'text', '[[Episode IV]]'], ['cast', 'list', ['Mark Hamill', 77]],
      ['year', 'number', 1977], ['length', 'number', 2.25], ['favorite', 'checkbox', true], ['reply', 'checkbox', false],
      ['last', 'checkbox', null], ['release', 'date', '2020-08-21'], ['time', 'datetime', '2020-08-21T10:30:00'],
      ['tags', 'tags', ['personal', 'draft']], ['aliases', 'list', ['Star Wars']], ['cssclasses', 'list', ['special']],
    ]);
  });

  it('patches just the selected property, retains comments and CRLF, and quotes link strings', () => {
    const crlf = sample.replaceAll('\n', '\r\n');
    expect(apply(crlf, 'title', { name: 'display title', type: 'text', value: '[[Link]]' })).toBe(crlf.replace('title: A New Hope', 'display title: "[[Link]]"'));
    expect(apply(sample, 'last', { name: 'last', type: 'checkbox', value: true })).toBe(sample.replace('last: # unset', 'last: true # unset'));
    expect(apply(sample, 'cast', { name: 'cast', type: 'list', value: ['[[Actor]]', 77] })).toBe(sample.replace('- Mark Hamill', '- "[[Actor]]"'));
    expect(apply(sample, 'reply')).toBe(sample.replace('reply: false\n', ''));
    expect(apply(sample, undefined, {name: 'new date', type: 'datetime', value: '2024-02-29T13:05'})).toContain('new date: 2024-02-29T13:05:00\n---\n');
  });

  it('creates and removes fences safely, including a manually typed delimiter', () => {
    const property = { name: 'aliases', type: 'list', value: ['Star Wars'] } as const;
    const input: PropertyInput = { ...property, value: [...property.value] };
    expect(apply('\uFEFF# Note\r\n', undefined, input)).toBe('\uFEFF---\r\naliases:\r\n  - "Star Wars"\r\n---\r\n\r\n# Note\r\n');
    expect(apply('---', undefined, input)).toBe('---\naliases:\n  - "Star Wars"\n---\n');
    expect(apply('---\na: 1\n---\n# Body', 'a')).toBe('# Body');
    expect(changeProperty('---\na: 1\n', undefined, input)).toHaveProperty('error');
  });

  it('does not rewrite complex YAML, duplicate keys, aliases with anchors, or invalid literals', () => {
    expect(changeProperty(sample, undefined, { name: 'TITLE', type: 'text', value: 'other' })).toHaveProperty('error');
    expect(changeProperty(sample, 'release', { name: 'release', type: 'date', value: '2023-02-29' })).toHaveProperty('error');
    const source = '---\nconfig: { nested: true }\nref: &a value\ncopy: *a\nchoices:\n  - one # important\nend: unchanged\n---\n';
    for (const name of ['config', 'ref', 'copy', 'choices']) expect(changeProperty(source, name)).toHaveProperty('error');
    expect(apply(source, 'end', { name: 'end', type: 'number', value: 2 })).toBe(source.replace('end: unchanged', 'end: 2'));
    expect(readProperties('---\na: 1\nA: 2\n---\n').error).toMatch(/unique/);
    expect(changeProperty('---\na: [oops\n---\n', undefined, {name:'new', type:'text', value:'ok'})).toHaveProperty('error');
  });

  it('reads JSON as metadata and converts it to YAML only on an explicit edit', () => {
    const json = '---\n{\n  "tags": ["journal"],\n  "publish": false\n}\n---\n# Body';
    expect(readProperties(json).rows.map(p => p.type)).toEqual(['tags', 'checkbox']);
    expect(apply(json, 'publish', { name: 'publish', type: 'checkbox', value: true })).toBe('---\ntags:\n  - "journal"\npublish: true\n---\n# Body');
  });

  it.each(['visible', 'hidden', 'source'] as const)('adds the first property inline in %s mode', mode => {
    const source = '# Note\nBody';
    const actions = { save: updateProperty, source: vi.fn(), follow: vi.fn(), searchTag: vi.fn(), openWeb: vi.fn() };
    const view = new EditorView({ parent: document.body, state: newEditorState(source, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
    try {
      view.dispatch({ effects: propertyView.reconfigure([propertyDisplay.of(mode), propertyControls.of(actions)]) });
      startPropertyDraft(view);
      const form = view.dom.querySelector<HTMLFormElement>('.wb-property-form')!;
      const name = form.querySelector<HTMLInputElement>('[aria-label="Property name"]')!;
      expect(document.activeElement).toBe(name);
      expect(view.state.sliceDoc()).toBe(source);
      name.value = 'tags';
      name.dispatchEvent(new Event('input', { bubbles: true }));
      const tags = form.querySelector<HTMLTextAreaElement>('textarea')!;
      tags.value = 'bad tag';
      form.requestSubmit();
      expect(form.querySelector('[role="alert"]')?.textContent).toContain('Invalid tag');
      expect(view.state.sliceDoc()).toBe(source);
      tags.value = '#work/notes\npersonal';
      form.requestSubmit();
      expect(view.state.sliceDoc()).toBe('---\ntags:\n  - "work/notes"\n  - "personal"\n---\n\n' + source);
      expect(view.dom.querySelector('.wb-property-form')).toBeNull();
      expect(!!view.dom.querySelector('.wb-properties')).toBe(mode === 'visible');
      expect(undo(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe(source);
    } finally { view.destroy(); }
  });

  it('edits the same buffer as Source and preserves undo, CRLF, and widget actions', () => {
    const crlf = sample.replaceAll('\n', '\r\n');
    const follow = vi.fn();
    const actions = { save: updateProperty, source: vi.fn(), follow, searchTag: vi.fn(), openWeb: vi.fn() };
    const view = new EditorView({ parent: document.body, state: newEditorState(crlf, { anchor: 0, head: 0 }, true, false, { onUpdate() {}, follow() {} }) });
    try {
      view.dispatch({ effects: propertyView.reconfigure([propertyDisplay.of('visible'), propertyControls.of(actions), propertyTypes.of({ last: 'checkbox' })]) });
      expect(view.dom.querySelector('.wb-properties')?.textContent).toContain('A New Hope');
      expect(view.dom.classList.contains('wb-note-property-special')).toBe(true);
      view.dom.querySelector<HTMLButtonElement>('[aria-label="Open [[Episode IV]]"]')!.click();
      expect(follow).toHaveBeenCalledWith(view, 'Episode IV', undefined, false);
      view.dom.querySelector('[aria-label="Open [[Episode IV]]"]')!.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
      expect(follow).toHaveBeenLastCalledWith(view, 'Episode IV', undefined, true);
      view.dom.querySelector<HTMLInputElement>('input[aria-label="last"]')!.click();
      expect(view.state.sliceDoc()).toBe(crlf.replace('last: # unset', 'last: true # unset'));
      expect(undo(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe(crlf);
      expect(redo(view)).toBe(true);
      expect(view.state.sliceDoc()).toBe(crlf.replace('last: # unset', 'last: true # unset'));
      const editTitle = () => view.dom.querySelector<HTMLButtonElement>('[aria-label="Edit property title"]')!;
      editTitle().click();
      let form = view.dom.querySelector<HTMLFormElement>('.wb-property-form')!;
      let field = form.querySelector<HTMLInputElement>('[aria-label="Property value"]')!;
      expect(document.activeElement).toBe(field);
      field.value = 'Draft';
      field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(view.state.sliceDoc()).not.toContain('Draft');
      expect(document.activeElement).toBe(editTitle());
      editTitle().click();
      form = view.dom.querySelector<HTMLFormElement>('.wb-property-form')!;
      field = form.querySelector<HTMLInputElement>('[aria-label="Property value"]')!;
      field.value = 'Next';
      form.requestSubmit();
      expect(view.state.sliceDoc()).toContain('title: "Next" # keep\r\n');
      expect(view.dom.querySelector('.wb-property-form')).toBeNull();
      expect(document.activeElement).toBe(editTitle());
      view.dispatch({ effects: propertyView.reconfigure([propertyDisplay.of('hidden'), propertyControls.of(actions)]) });
      expect(view.dom.querySelector('.wb-properties')).toBeNull();
      expect(view.contentDOM.textContent).not.toContain('reply: false');
      view.dispatch({ effects: propertyView.reconfigure([propertyDisplay.of('source'), propertyControls.of(actions)]) });
      expect(view.contentDOM.textContent).toContain('reply: false');
      expect(view.contentDOM.textContent).toContain('[[Episode IV]]');
      expect(htmlSnippet(document, '.special span.label { color: red }')).toContain('.wb-note-property-special span.wb-author-html-label');
    } finally { view.destroy(); }
  });
});
