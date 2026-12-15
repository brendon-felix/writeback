import type { CompletionSource } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { bracketMatching, codeFolding, ensureSyntaxTree, HighlightStyle, indentOnInput, languageDataProp, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { fenceLanguage } from './fence-languages';
import { codeColors, scopedCodeColors } from './code-colors';
import { search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorSelection, EditorState, findClusterBreak, Prec, Text } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { drawSelection, EditorView, keymap, lineNumbers, rectangularSelection, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { styleTags, Tag, tags } from '@lezer/highlight';
import { Autolink, Strikethrough, Table } from '@lezer/markdown';
import type { MarkdownConfig } from '@lezer/markdown';
import { getCM, vim } from '@replit/codemirror-vim';
import { linkAt, livePreview, selectionAt, sourceLinkPreview, wikiMarkdown } from './preview';
import { wikiCatalog, wikiContext, type WikiContext } from './wiki-links';
import { textSelection } from './selection';
import { listEditing } from './lists';
import { tabIndentation } from './indentation';
import { foldSlide } from './fold-slide';
import { headingFolding } from './heading-fold';
import { frontmatterEnd, keepCaretOutsideFrontmatter } from './frontmatter';
import { notePropertyClasses, propertyView } from './property-preview';
import { noteTarget } from './note-target';
import { embedRevisions, renderNoteEmbed, type EmbedRenderer } from './note-embed';
import { runEmbeddedQuery } from './fenced-embeds';
import { editorScrollMargins, smoothScroll } from './smooth-scroll';
import { alternateTasks } from './tasks';
import { markdownExtras } from './markdown-extras';
import { installVimClipboard } from './vim-clipboard';
import { loadVaultImage, type VaultImageLoader } from './image-preview';
import { noteCaret, parkedEscape } from './note-caret';
import { autoPair } from './auto-pair';
import { caretCompletions } from './caret-completions';
import { aiCompletions, type AiEditorOptions } from './ai-completion';
import { vimRepeatHistory } from './vim-repeat-history';
import { vimSurround } from './vim-surround';
import { setHeadingLevel } from './editor-palette-commands';

export const previewMode = new Compartment();
export const vimMode = new Compartment();
const vimForState = new WeakMap<EditorState, NonNullable<ReturnType<typeof getCM>>>();
export const vimEditing: Extension = [
  Prec.high(vim()),
  vimRepeatHistory,
  vimSurround(),
  ViewPlugin.define(view => {
    // Vim mode is view-local; expose it to the pointer transaction filter.
    const cm = getCM(view);
    if (cm) installVimClipboard();
    const remember = () => { if (cm) vimForState.set(view.state, cm); };
    remember();
    return { update: remember };
  }),
  EditorState.transactionFilter.of(tr => {
    // A block selection may intentionally put several cursors at line ends.
    if (!tr.isUserEvent('select.pointer') || !tr.selection || tr.selection.ranges.length > 1 || tr.docChanged) return tr;
    const mode = vimForState.get(tr.startState)?.state.vim;
    if (!mode || mode.insertMode) return tr;
    const { main } = tr.selection;
    const line = tr.newDoc.lineAt(main.head);
    if (!main.empty || main.head !== line.to || !line.length) return tr;
    return [tr, { selection: tr.selection.replaceRange(EditorSelection.cursor(line.from + findClusterBreak(line.text, line.length, false))), sequential: true }];
  }),
];
const multipleCursors = [
  EditorState.allowMultipleSelections.of(true),
  EditorView.clickAddsSelectionRange.of(event => event.button === 0 && event.altKey && !event.shiftKey && !event.ctrlKey && !event.metaKey),
  rectangularSelection({ eventFilter: event => event.button === 1 || (event.button === 0 && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey) }),
  Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.key !== 'Escape' || event.isComposing || view.composing || view.state.selection.ranges.length < 2) return false;
      const vimState = getCM(view)?.state.vim;
      // Vim owns its Visual Block cursor set and the Insert mode it creates.
      if (!vimState || vimState.visualBlock || vimState.wasInVisualBlock) return false;
      view.dispatch({ selection: EditorSelection.cursor(view.state.selection.main.head), userEvent: 'select' });
      // Let the same Escape cancel Vim operators or exit Insert/Visual mode.
      return false;
    },
    auxclick(event) { return event.button === 1; },
  })),
];

export const lineNumberMode = new Compartment();
export const spellcheckMode = new Compartment();
export const spellcheckOn = EditorView.contentAttributes.of({ spellcheck: 'true' });
export const spellcheckOff = EditorView.contentAttributes.of({ spellcheck: 'false' });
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
  WikiEmbed: tags.link,
  CodeMark: codeMark,
})] };
export const markdownLanguage = markdown({ codeLanguages: fenceLanguage, extensions: [Table, alternateTasks, Strikethrough, Autolink, wikiMarkdown, markdownExtras, markdownTokens], addKeymap: false });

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

export const sourceDisplay = [EditorView.editorAttributes.of({ class: 'wb-source' }), syntaxHighlighting(sourceMarkdown), sourceLinkPreview];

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
  { tag: tags.string, color: 'var(--teal)' },
  { tag: tags.quote, class: 'wb-preview-quote-text' },
  { tag: [tags.number, tags.atom], color: 'var(--code-number)' },
  { tag: [tags.emphasis], fontStyle: 'italic' },
  { tag: [tags.strong], fontWeight: '650' },
], { scope: markdownLanguage.language });

const fencedCodeHighlighting = syntaxHighlighting(scopedCodeColors(type => type.prop(languageDataProp) !== markdownLanguage.language.data));

export type NoteLink = (id: string, heading?: string, relative?: boolean, inNewTab?: boolean) => void;

export type EditorHooks = {
  onUpdate(update: ViewUpdate): void; follow: NoteLink; openWeb?(url: string): void;
  loadImage?: VaultImageLoader;
  searchTag?(name: string): void;
  wiki?: WikiContext;
  linkCompletion?: CompletionSource;
  readOnly?: boolean;
  onParkedEscape?(view: EditorView): boolean;
  query?: (query: string) => Promise<import('./native').NoteSearchResults>;
  embeds?: {
    read: (id: string) => Promise<string>;
    follow: (source: string, target: string, heading?: string, inNewTab?: boolean, relative?: boolean) => void;
    image?: (source: string, path: string, wiki: boolean) => Promise<ArrayBuffer>;
    trail?: readonly string[];
    budget?: { remaining: number };
  };
  ai?: Omit<AiEditorOptions, 'isLive'>;
  linkMenu?(event: MouseEvent, id: string, heading?: string, relative?: boolean, source?: string): void;
};

function renderedLink(event: Event) {
  return event.target instanceof Element ? event.target.closest<HTMLElement>('[data-note], [data-web-link], [data-tag]') : null;
}

function activateLink(event: MouseEvent | KeyboardEvent, hooks: EditorHooks) {
  const link = renderedLink(event);
  if (!link) return false;
  event.preventDefault();
  const { note, heading, webLink, relative, tag } = link.dataset;
  if (tag) hooks.searchTag?.(tag);
  else if (webLink) hooks.openWeb?.(webLink);
  else if (note !== undefined && (note || heading)) {
    if (event.metaKey || event.ctrlKey || link.dataset.attachment !== undefined) hooks.follow(note, heading || undefined, relative !== undefined, true);
    else if (relative !== undefined) hooks.follow(note, heading || undefined, true);
    else hooks.follow(note, heading || undefined);
  }
  return true;
}

function embedRenderer(hooks: EditorHooks, embeds: NonNullable<EditorHooks['embeds']>): EmbedRenderer {
  return async (parent, content, spec, signal) => {
    const id = spec.id!;
    const trail = embeds.trail ?? [];
    const key = `${id}#${spec.heading ?? ''}`;
    const budget = embeds.budget ?? { remaining: 12 };
    if (trail.includes(key)) throw new Error('Circular note embed.');
    if (trail.length >= 3 || budget.remaining-- <= 0) throw new Error('Nested embed preview limit reached.');
    const source = id === spec.context?.source && !trail.length ? parent.state.doc.toString() : await embeds.read(id);
    if (signal.aborted) return;
    const scanLimit = 256_000;
    const displayLimit = 24_000;
    const doc = Text.of(source.slice(0, scanLimit).split(/\r\n|\n|\r/));
    const start = frontmatterEnd(doc);
    const range = spec.heading ? noteTarget(doc, markdownLanguage.language.parser.parse(doc.toString()), spec.heading, start) : { from: start, to: doc.length };
    if (!range) throw new Error(source.length > scanLimit ? 'Target not found within the preview limit.' : 'Heading or block not found.');
    const truncated = range.to - range.from > displayLimit || (range.to === doc.length && source.length > scanLimit);
    const snippet = doc.sliceString(range.from, Math.min(range.to, range.from + displayLimit)).trimEnd();
    content.replaceChildren();
    if (!snippet.trim()) { content.textContent = 'This note has no content.'; return; }
    const nested = new EditorView({ parent: content, state: newEditorState(snippet, { anchor: 0, head: 0 }, true, false, {
      readOnly: true, onUpdate() {}, openWeb: hooks.openWeb, searchTag: hooks.searchTag,
      embeds: { ...embeds, trail: [...trail, key], budget },
      wiki: spec.context && { ...spec.context, source: id },
      follow: (target, heading, relative, inNewTab) => embeds.follow(id, target, heading, inNewTab, relative),
      linkMenu: hooks.linkMenu && ((event, target, heading, relative, source) => hooks.linkMenu!(event, target, heading, relative, source ?? id)),
      loadImage: embeds.image && id.startsWith('vault-') ? (path, wiki) => embeds.image!(id, path, wiki) : undefined,
    }) });
    signal.addEventListener('abort', () => nested.destroy(), { once: true });
    if (truncated) {
      const limit = content.ownerDocument.createElement('p');
      limit.className = 'wb-note-embed-unavailable';
      limit.textContent = 'Preview truncated. Open the source note to read the rest.';
      content.append(limit);
    }
  };
}

const lineEnding = (doc: string) => doc.includes('\r\n') && !/(?<!\r)\n/.test(doc) ? EditorState.lineSeparator.of('\r\n') : [];

export function newSourceState(doc: string, start: { anchor: number; head: number }, modal: boolean,
  hooks: Pick<EditorHooks, 'onUpdate' | 'onParkedEscape'>, language: Extension = []) {
  const state = EditorState.create({ doc, extensions: [
    lineEnding(doc), language, syntaxHighlighting(codeColors), bracketMatching(), indentOnInput(),
    vimMode.of(modal ? vimEditing : []), lineNumberMode.of([]), spellcheckMode.of(spellcheckOff),
    search({ top: true }), folding, foldSlide, multipleCursors, noteCaret, drawSelection(), textSelection, history(),
    ...(hooks.onParkedEscape ? [parkedEscape.of(hooks.onParkedEscape)] : []),
    EditorView.lineWrapping, alignCursorOnResize, trackCaretWindowFocus, smoothScroll,
    EditorView.scrollMargins.of(() => editorScrollMargins),
    EditorView.editorAttributes.of({ class: 'wb-source wb-source-file' }),
    EditorView.contentAttributes.of({ 'aria-label': 'Source file' }),
    EditorView.updateListener.of(hooks.onUpdate),
    keymap.of([indentWithTab, ...searchKeymap, ...defaultKeymap, ...historyKeymap]),
  ] });
  return state.update({ selection: selectionAt(state, start.anchor, start.head) }).state;
}

export function newEditorState(doc: string, start: { anchor: number; head: number }, live: boolean, modal: boolean, hooks: EditorHooks) {
  const state = EditorState.create({ doc, extensions: [
    lineEnding(doc),
    ...(hooks.loadImage ? [loadVaultImage.of(hooks.loadImage)] : []),
    ...(hooks.query ? [runEmbeddedQuery.of(hooks.query)] : []),
    ...(!hooks.readOnly ? [caretCompletions(hooks.linkCompletion)] : []),
    ...(!hooks.readOnly && hooks.ai ? [aiCompletions({ ...hooks.ai, isLive: state => previewMode.get(state) === livePreview })] : []),
    ...(hooks.readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false)] : []),
    ...(hooks.onParkedEscape ? [parkedEscape.of(hooks.onParkedEscape)] : []),
    ...(hooks.embeds ? [renderNoteEmbed.of(embedRenderer(hooks, hooks.embeds)), embedRevisions] : []),
    wikiCatalog.of(hooks.wiki ? wikiContext.of(hooks.wiki) : []),
    previewMode.of(live ? livePreview : sourceDisplay),
    propertyView.of([]),
    notePropertyClasses,
    keepCaretOutsideFrontmatter,
    vimMode.of(modal ? vimEditing : []),
    lineNumberMode.of([]),
    headingFolding, markdownLanguage, search({ top: true }), folding, foldSlide, listEditing, tabIndentation, ...(hooks.readOnly ? [] : [multipleCursors, noteCaret, autoPair, drawSelection(), textSelection, history()]), syntaxHighlighting(highlighting), fencedCodeHighlighting, EditorView.lineWrapping, alignCursorOnResize, trackCaretWindowFocus, smoothScroll,
    EditorView.scrollMargins.of(() => editorScrollMargins),
    EditorView.contentAttributes.of({ 'aria-label': hooks.readOnly ? 'Embedded Markdown' : 'Markdown note' }),
    spellcheckMode.of(spellcheckOff),
    EditorView.updateListener.of(hooks.onUpdate),
    keymap.of([
      ...(!hooks.readOnly ? [0, 1, 2, 3, 4, 5, 6].map(level => ({
        key: `Mod-${level}`, run: (view: EditorView) => setHeadingLevel(view, level), preventDefault: true,
      })) : []),
      { key: 'Mod-Enter', run(view) {
        const link = linkAt(view.state, view.state.selection.main.head);
        if (!link) return false;
        hooks.follow(link.id, link.heading, link.relative, link.inNewTab);
        return true;
      } },
      ...searchKeymap, ...defaultKeymap, ...historyKeymap,
    ]),
    Prec.highest(EditorView.domEventHandlers({
      keydown(event) {
        // A focused tag or link owns Enter/Space; the editor proper still
        // passes those keys to Vim (or ordinary text editing).
        return (event.key === 'Enter' || event.key === ' ') && !event.isComposing && activateLink(event, hooks);
      },
    })),
    Prec.high(EditorView.domEventHandlers({
      mousedown(event) {
        // Let click activate the existing rendered label before a caret can reveal its source.
        if (event.button !== 0 || event.shiftKey || event.altKey || !renderedLink(event)) return false;
        event.preventDefault();
        return true;
      },
      click(event) {
        return event.button === 0 && !event.shiftKey && !event.altKey && activateLink(event, hooks);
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
  const { state } = view;
  const tree = ensureSyntaxTree(state, state.doc.length, 100) ?? syntaxTree(state);
  const at = noteTarget(state.doc, tree, wanted, frontmatterEnd(state.doc))?.anchor;
  if (at === undefined) return false;
  view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 20 }) });
  return true;
}
