import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, LanguageDescription, syntaxHighlighting } from '@codemirror/language';
import { searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import { drawSelection, EditorView, keymap } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { GFM } from '@lezer/markdown';
import { vim } from '@replit/codemirror-vim';
import { livePreview, selectionAt, wikiAt, wikiMarkdown } from './preview';

export const previewMode = new Compartment();
export const vimMode = new Compartment();
const fenceLanguages = [
  LanguageDescription.of({ name: 'JavaScript', alias: ['js', 'jsx', 'mjs'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }) }),
  LanguageDescription.of({ name: 'TypeScript', alias: ['ts', 'tsx'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }) }),
  LanguageDescription.of({ name: 'JSON', load: async () => (await import('@codemirror/lang-json')).json() }),
  LanguageDescription.of({ name: 'Python', alias: ['py'], load: async () => (await import('@codemirror/lang-python')).python() }),
  LanguageDescription.of({ name: 'Rust', alias: ['rs'], load: async () => (await import('@codemirror/lang-rust')).rust() }),
];
export const markdownLanguage = markdown({ codeLanguages: fenceLanguages, extensions: [GFM, wikiMarkdown], addKeymap: false });

const highlighting = HighlightStyle.define([
  { tag: [tags.processingInstruction, tags.comment], color: 'var(--faint)' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.bool], color: 'var(--accent)' },
  { tag: [tags.string, tags.quote], color: 'var(--teal)' },
  { tag: [tags.number, tags.atom], color: 'var(--code-number)' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '650' },
]);

export type NoteLink = (id: string, heading?: string) => void;
export type EditorHooks = { onUpdate(update: ViewUpdate): void; follow: NoteLink };

export function newEditorState(doc: string, start: { anchor: number; head: number }, live: boolean, modal: boolean, hooks: EditorHooks) {
  const crlf = doc.includes('\r\n') && !/(?<!\r)\n/.test(doc);
  const state = EditorState.create({ doc, extensions: [
    ...(crlf ? [EditorState.lineSeparator.of('\r\n')] : []),
    previewMode.of(live ? livePreview : []),
    vimMode.of(modal ? Prec.high(vim()) : []),
    markdownLanguage, drawSelection(), history(), syntaxHighlighting(highlighting), EditorView.lineWrapping,
    EditorView.scrollMargins.of(() => ({ top: 66, bottom: 35 })),
    EditorView.contentAttributes.of({ 'aria-label': 'Markdown note', spellcheck: 'false' }),
    EditorView.updateListener.of(hooks.onUpdate),
    keymap.of([
      { key: 'Mod-Enter', run(view) {
        const link = wikiAt(view.state, view.state.selection.main.head);
        if (!link?.id) return false;
        hooks.follow(link.id, link.heading);
        return true;
      } },
      ...searchKeymap, ...defaultKeymap, ...historyKeymap,
    ]),
    EditorView.domEventHandlers({ mousedown(event) {
      if (!event.metaKey && !event.ctrlKey) return false;
      if (!(event.target instanceof Element)) return false;
      const hit = event.target.closest<HTMLElement>('[data-note]');
      if (!hit?.dataset.note) return false;
      event.preventDefault();
      hooks.follow(hit.dataset.note, hit.dataset.heading || undefined);
      return true;
    } }),
  ] });
  return state.update({ selection: selectionAt(state, start.anchor, start.head) }).state;
}

export function gotoHeading(view: EditorView, wanted: string) {
  const normalize = (s: string) => s.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  const target = normalize(wanted);
  for (let i = 1; i <= view.state.doc.lines; i++) {
    const line = view.state.doc.line(i);
    const heading = /^#{1,6}[\t ]+(.+?)[\t ]*#*$/.exec(line.text);
    if (heading && normalize(heading[1]) === target) {
      view.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: 'start', yMargin: 20 }) });
      return true;
    }
  }
  return false;
}
