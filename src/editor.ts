import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { codeFolding, ensureSyntaxTree, HighlightStyle, LanguageDescription, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, findClusterBreak, Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { styleTags, Tag, tags } from '@lezer/highlight';
import { Autolink, Strikethrough, Table } from '@lezer/markdown';
import type { MarkdownConfig } from '@lezer/markdown';
import { getCM, vim } from '@replit/codemirror-vim';
import { livePreview, selectionAt, wikiAt, wikiMarkdown, wikiSourcePreview } from './preview';
import { wikiCatalog, wikiContext, type WikiContext } from './wiki-links';
import { textSelection } from './selection';
import { listEditing } from './lists';
import { tabIndentation } from './indentation';
import { foldSlide } from './fold-slide';
import { headingFolding } from './heading-fold';
import { keepCaretOutsideFrontmatter } from './frontmatter';
import { editorScrollMargins, smoothScroll } from './smooth-scroll';
import { alternateTasks } from './tasks';
import { markdownExtras } from './markdown-extras';
import { loadVaultImage, type VaultImageLoader } from './image-preview';

export const previewMode = new Compartment();
export const vimMode = new Compartment();
const vimForState = new WeakMap<EditorState, NonNullable<ReturnType<typeof getCM>>>();
export const vimEditing: Extension = [
  Prec.high(vim()),
  ViewPlugin.define(view => {
    // Vim mode is view-local; expose it to the pointer transaction filter.
    const cm = getCM(view);
    const remember = () => { if (cm) vimForState.set(view.state, cm); };
    remember();
    return { update: remember };
  }),
  EditorState.transactionFilter.of(tr => {
    if (!tr.isUserEvent('select.pointer') || !tr.selection || tr.docChanged) return tr;
    const mode = vimForState.get(tr.startState)?.state.vim;
    if (!mode || mode.insertMode) return tr;
    const { main } = tr.selection;
    const line = tr.newDoc.lineAt(main.head);
    if (!main.empty || main.head !== line.to || !line.length) return tr;
    return [tr, { selection: tr.selection.replaceRange(EditorSelection.cursor(line.from + findClusterBreak(line.text, line.length, false))), sequential: true }];
  }),
];
export const lineNumberMode = new Compartment();
export const numberedGutter = [lineNumbers(), EditorView.editorAttributes.of({ class: 'wb-numbered' })];

// Window activation can change without moving DOM focus out of the editor.
const trackCaretWindowFocus = ViewPlugin.define(view => {
  const doc = view.dom.ownerDocument;
  const win = doc.defaultView;
  const active = () => view.dom.removeAttribute('data-wb-window-inactive');
  const inactive = () => view.dom.setAttribute('data-wb-window-inactive', '');
  if (!doc.hasFocus()) inactive();
  win?.addEventListener('focus', active);
  win?.addEventListener('blur', inactive);
  return { destroy() {
    win?.removeEventListener('focus', active);
    win?.removeEventListener('blur', inactive);
    active();
  } };
});

// Both cursor layers use measured coordinates. CodeMirror's normal resize
// debounce lets the text reflow before those layers catch up during a drag.
const alignCursorOnResize = ViewPlugin.define(view => {
  const ResizeObserver = view.dom.ownerDocument.defaultView?.ResizeObserver;
  if (!ResizeObserver) return {};
  let width = view.scrollDOM.clientWidth, height = view.scrollDOM.clientHeight;
  let contentWidth = view.contentDOM.clientWidth;
  const observer = new ResizeObserver(() => {
    const nextWidth = view.scrollDOM.clientWidth, nextHeight = view.scrollDOM.clientHeight;
    const nextContentWidth = view.contentDOM.clientWidth;
    if (width === nextWidth && height === nextHeight && contentWidth === nextContentWidth) return;
    width = nextWidth;
    height = nextHeight;
    contentWidth = nextContentWidth;
    if (!width || !height) return;
    view.requestMeasure();
    // ResizeObserver runs before paint, after reflow. A measured block lookup
    // flushes layout now, including the Vim and selection layers.
    view.lineBlockAtHeight(view.scrollDOM.scrollTop);
  });
  observer.observe(view.scrollDOM);
  observer.observe(view.contentDOM);
  return { destroy: () => observer.disconnect() };
});
const fenceLanguages = [
  LanguageDescription.of({ name: 'JavaScript', alias: ['js', 'jsx', 'mjs'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ jsx: true }) }),
  LanguageDescription.of({ name: 'TypeScript', alias: ['ts', 'tsx'], load: async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }) }),
  LanguageDescription.of({ name: 'JSON', load: async () => (await import('@codemirror/lang-json')).json() }),
  LanguageDescription.of({ name: 'Python', alias: ['py'], load: async () => (await import('@codemirror/lang-python')).python() }),
  LanguageDescription.of({ name: 'Rust', alias: ['rs'], load: async () => (await import('@codemirror/lang-rust')).rust() }),
];
// Markdown's default grammar shares one generic tag across most punctuation.
// Give structural markers their own roles without changing the parser or code languages.
const headingMark = Tag.define(tags.processingInstruction);
const listMark = Tag.define(tags.processingInstruction);
const quoteMark = Tag.define(tags.processingInstruction);
const linkMark = Tag.define(tags.processingInstruction);
const codeMark = Tag.define(tags.processingInstruction);
const markdownTokens: MarkdownConfig = { props: [styleTags({
  HeaderMark: headingMark,
  ListMark: listMark,
  QuoteMark: quoteMark,
  LinkMark: linkMark,
  WikiLink: tags.link,
  CodeMark: codeMark,
})] };
export const markdownLanguage = markdown({ codeLanguages: fenceLanguages, extensions: [Table, alternateTasks, Strikethrough, Autolink, wikiMarkdown, markdownExtras, markdownTokens], addKeymap: false });

const sourceMarkdown = HighlightStyle.define([
  { tag: tags.heading, class: 'wb-syntax-heading' },
  { tag: headingMark, class: 'wb-syntax-heading-mark' },
  { tag: [listMark, tags.contentSeparator, tags.processingInstruction], class: 'wb-syntax-marker' },
  { tag: [tags.quote, quoteMark], class: 'wb-syntax-quote' },
  { tag: tags.link, class: 'wb-syntax-link' },
  { tag: linkMark, class: 'wb-syntax-link-mark' },
  { tag: tags.url, class: 'wb-syntax-url' },
  { tag: [tags.monospace, codeMark], class: 'wb-syntax-code' },
  { tag: [tags.labelName, tags.atom, tags.escape, tags.character], class: 'wb-syntax-literal' },
  { tag: tags.strong, class: 'wb-syntax-strong' },
  { tag: tags.emphasis, class: 'wb-syntax-emphasis' },
  { tag: tags.strikethrough, class: 'wb-syntax-strike' },
], { scope: markdownLanguage.language });

export const sourceDisplay = [EditorView.editorAttributes.of({ class: 'wb-source' }), syntaxHighlighting(sourceMarkdown), wikiSourcePreview];

const folding = codeFolding({
  placeholderDOM(view, unfold) {
    const button = view.dom.ownerDocument.createElement('button');
    button.type = 'button';
    button.className = 'cm-foldPlaceholder';
    button.textContent = '…';
    button.title = view.state.phrase('unfold');
    button.setAttribute('aria-label', view.state.phrase('Unfold section'));
    // Selecting the fold boundary on press can reveal Markdown and move the
    // button before mouseup, swallowing the click or opening without a slide.
    button.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
    button.addEventListener('click', event => {
      if (button.matches(':focus')) view.focus();
      unfold(event);
    });
    return button;
  },
});

const highlighting = HighlightStyle.define([
  { tag: [tags.processingInstruction, tags.comment], color: 'var(--faint)' },
  { tag: [tags.keyword, tags.operatorKeyword, tags.bool], color: 'var(--accent)' },
  { tag: [tags.string, tags.quote], color: 'var(--teal)' },
  { tag: [tags.number, tags.atom], color: 'var(--code-number)' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '650' },
]);

export type NoteLink = (id: string, heading?: string, relative?: boolean) => void;
export type EditorHooks = {
  onUpdate(update: ViewUpdate): void; follow: NoteLink; openWeb?(url: string): void;
  loadImage?: VaultImageLoader;
  wiki?: WikiContext;
  linkMenu?(event: MouseEvent, id: string, heading?: string, relative?: boolean): void;
};

function renderedLink(event: Event) {
  return event.target instanceof Element ? event.target.closest<HTMLElement>('[data-note], [data-web-link]') : null;
}

function activateLink(event: Event, hooks: EditorHooks) {
  const link = renderedLink(event);
  if (!link) return false;
  event.preventDefault();
  const { note, heading, webLink, relative } = link.dataset;
  if (webLink) hooks.openWeb?.(webLink);
  else if (note !== undefined && (note || heading)) {
    if (relative !== undefined) hooks.follow(note, heading || undefined, true);
    else hooks.follow(note, heading || undefined);
  }
  return true;
}

export function newEditorState(doc: string, start: { anchor: number; head: number }, live: boolean, modal: boolean, hooks: EditorHooks) {
  const crlf = doc.includes('\r\n') && !/(?<!\r)\n/.test(doc);
  const state = EditorState.create({ doc, extensions: [
    ...(crlf ? [EditorState.lineSeparator.of('\r\n')] : []),
    ...(hooks.loadImage ? [loadVaultImage.of(hooks.loadImage)] : []),
    wikiCatalog.of(hooks.wiki ? wikiContext.of(hooks.wiki) : []),
    previewMode.of(live ? livePreview : sourceDisplay),
    keepCaretOutsideFrontmatter,
    vimMode.of(modal ? vimEditing : []),
    lineNumberMode.of([]),
    headingFolding, markdownLanguage, search({ top: true }), folding, foldSlide, listEditing, tabIndentation, drawSelection(), textSelection, history(), syntaxHighlighting(highlighting), EditorView.lineWrapping, alignCursorOnResize, trackCaretWindowFocus, smoothScroll,
    EditorView.scrollMargins.of(() => editorScrollMargins),
    EditorView.contentAttributes.of({ 'aria-label': 'Markdown note', spellcheck: 'false' }),
    EditorView.updateListener.of(hooks.onUpdate),
    keymap.of([
      { key: 'Mod-Enter', run(view) {
        const link = wikiAt(view.state, view.state.selection.main.head);
        if (!link || (!link.id && !link.heading)) return false;
        hooks.follow(link.id, link.heading);
        return true;
      } },
      ...searchKeymap, ...defaultKeymap, ...historyKeymap,
    ]),
    Prec.high(EditorView.domEventHandlers({
      mousedown(event) {
        // Let click activate the existing rendered label before a caret can reveal its source.
        if (event.button !== 0 || event.shiftKey || !renderedLink(event)) return false;
        event.preventDefault();
        return true;
      },
      click(event) {
        return event.button === 0 && !event.shiftKey && activateLink(event, hooks);
      },
      keydown(event) {
        return (event.key === 'Enter' || event.key === ' ') && !event.isComposing && activateLink(event, hooks);
      },
      contextmenu(event) {
        const hit = renderedLink(event);
        if (hit?.dataset.note === undefined || !hooks.linkMenu) return false;
        event.preventDefault();
        if (hit.dataset.relative !== undefined) hooks.linkMenu(event, hit.dataset.note, hit.dataset.heading || undefined, true);
        else hooks.linkMenu(event, hit.dataset.note, hit.dataset.heading || undefined);
        return true;
      },
    })),
  ] });
  return state.update({ selection: selectionAt(state, start.anchor, start.head) }).state;
}

export function gotoHeading(view: EditorView, wanted: string) {
  const normalize = (s: string) => s.trim().toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
  const target = normalize(wanted);
  const { state } = view;
  const tree = ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);
  let at: number | undefined;
  tree.iterate({ enter(node) {
    if (at !== undefined) return false;
    if (wanted.startsWith('^')) {
      if (node.name === 'BlockId' && state.sliceDoc(node.from, node.to) === wanted) at = node.from;
    } else if (/^(?:ATX|Setext)Heading[1-6]$/.test(node.name)) {
      const line = state.doc.lineAt(node.from);
      const label = state.sliceDoc(node.from, line.to).replace(/^#{1,6}[\t ]+|[\t ]+#+[\t ]*$/g, '');
      if (normalize(label) === target) at = line.from;
    }
  } });
  if (at === undefined) return false;
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 20 }) });
  return true;
}
