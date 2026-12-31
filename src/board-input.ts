import { defaultKeymap, history, historyKeymap, indentLess } from '@codemirror/commands';
import type { CompletionSource } from '@codemirror/autocomplete';
import { autoPair } from './auto-pair';
import { caretCompletions } from './caret-completions';
import { Compartment, EditorState, RangeSetBuilder } from '@codemirror/state';
import { Decoration, EditorView, keymap, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';
import { readText, styleClass } from './board-text';
import { markdownLanguage } from './editor';
import { setHeadingLevel } from './editor-palette-commands';
import { tabIndentation } from './indentation';
import { listEditing } from './lists';

function decorate(view: EditorView): DecorationSet {
  const set = new RangeSetBuilder<Decoration>();
  for (const line of readText(view.state.sliceDoc())) {
    if (line.scale !== 1) set.add(line.from, line.from, Decoration.line({ attributes: { style: `font-size: ${line.scale}em` } }));
    // Code and tables line up in a fixed-width font.
    const fixed = line.rich && /^\s*(?:[`~]{3}|\|)/.test(line.embed!);
    for (const { from, to, style, mark, link } of line.runs) {
      const name = `${styleClass(fixed ? { code: true } : style)}${mark ? ' bt-mark' : ''}${link ? ' bt-link' : ''}`.trim();
      if (name) set.add(from, to, Decoration.mark({ class: name }));
    }
  }
  return set.finish();
}

const styling = ViewPlugin.fromClass(class {
  decorations: DecorationSet;
  constructor(view: EditorView) { this.decorations = decorate(view); }
  update(update: ViewUpdate) { if (update.docChanged) this.decorations = decorate(update.view); }
}, { decorations: plugin => plugin.decorations });

const theme = EditorView.theme({
  '&, &.cm-focused': { outline: 'none' },
  '.cm-scroller': { overflow: 'visible', fontFamily: 'inherit', lineHeight: 'inherit' },
  '.cm-content': { padding: '0', minWidth: '24px', caretColor: 'var(--accent)' },
  '.cm-line': { padding: '0' },
  // Spaces at the end of a row take no room, as in the board's own layout.
  '.cm-content.cm-lineWrapping': { whiteSpace: 'pre-wrap' },
});

export function boardInput(parent: HTMLElement, typed: (text: string) => void,
  reveal: (caret: { left: number; top: number; bottom: number }) => void, writing: () => boolean, completion?: CompletionSource) {
  const wrapping = new Compartment();
  let wraps = false;
  const extensions = () => [
    markdownLanguage, caretCompletions(completion), history(), listEditing, tabIndentation, autoPair,
    keymap.of([
      // As in a note, but Mod-0 stays the board's zoom.
      ...[1, 2, 3, 4, 5, 6].map(level => ({ key: `Mod-${level}`, run: (view: EditorView) => setHeadingLevel(view, level), preventDefault: true })),
      { key: 'Shift-Tab', run: indentLess }, ...defaultKeymap, ...historyKeymap,
    ]), styling, theme, wrapping.of(wraps ? EditorView.lineWrapping : []),
    EditorState.lineSeparator.of('\n'),
    // The input keeps the focus for its shortcuts, so while no text is being written only a paste may add any.
    EditorState.transactionFilter.of(change => change.docChanged && !writing() && !change.isUserEvent('input.paste') ? [] : change),
    EditorView.contentAttributes.of({ 'aria-label': 'Whiteboard text' }),
    EditorView.updateListener.of(update => {
      if (update.docChanged) typed(update.state.sliceDoc());
      if (update.docChanged || update.selectionSet) update.view.requestMeasure({
        key: reveal, read: view => view.coordsAtPos(view.state.selection.main.head), write: caret => { if (caret) reveal(caret); },
      });
    }),
    // The board pans to follow the caret; its elements must never scroll.
    EditorView.scrollHandler.of(() => true),
  ];
  const state = (doc: string, anchor = 0) => EditorState.create({ doc, selection: { anchor }, extensions: extensions() });
  const view = new EditorView({ state: state(''), parent });
  /** Wrap at the width of the board's text box, if it has one. */
  const wrap = (on: boolean) => {
    if (on !== wraps) view.dispatch({ effects: wrapping.reconfigure((wraps = on) ? EditorView.lineWrapping : []) });
  };
  return { view, wrap, load: (text: string, at?: number) => view.setState(state(text, at)) };
}
