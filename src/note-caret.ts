import { closeCompletion, completionStatus } from '@codemirror/autocomplete';
import { searchPanelOpen } from '@codemirror/search';
import { EditorState, Facet, Prec, StateEffect, StateField } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { getCM, Vim } from '@replit/codemirror-vim';

// CodeMirror always has a selection. While parked, its head is only a
// bookmark: it must neither paint a cursor nor reveal Markdown source.
const setParked = StateEffect.define<boolean>();
const parked = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setParked)) return effect.value;
    return value && !tr.selection && !tr.docChanged;
  },
  provide: field => EditorView.editorAttributes.from(field, (value): Record<string, string> => value ? { 'data-wb-caret-parked': '' } : {}),
});

export function caretParked(state: EditorState) { return state.field(parked, false) === true; }
export function editingRanges(state: EditorState) {
  return caretParked(state) || state.readOnly ? [] : state.selection.ranges;
}

export const parkedEscape = Facet.define<(view: EditorView) => boolean, ((view: EditorView) => boolean) | undefined>({
  combine: handlers => handlers[0],
});
const focusingParked = new WeakSet<EditorView>();

export function focusParkedCaret(view: EditorView) {
  parkCaret(view);
  focusingParked.add(view);
  try { view.focus(); }
  finally { focusingParked.delete(view); }
}

export function parkCaret(view: EditorView) {
  if (caretParked(view.state) || view.composing) return;
  const { main, ranges } = view.state.selection;
  view.dispatch({
    selection: main.empty && ranges.length === 1 ? undefined : { anchor: main.head },
    effects: setParked.of(true),
  });
}

function resume(view: EditorView) {
  if (!caretParked(view.state)) return;
  view.dispatch({ effects: setParked.of(false), scrollIntoView: true });
}

function resumeOnly(event: KeyboardEvent) {
  return !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && (event.key === 'Enter' || event.key === 'Tab');
}

function navigationKey(key: string) {
  return key.startsWith('Arrow') || ['Home', 'End', 'PageUp', 'PageDown'].includes(key);
}

function handleParkedEscape(event: KeyboardEvent, view: EditorView) {
  return !event.repeat && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey &&
    !completionStatus(view.state) && !searchPanelOpen(view.state) && view.state.facet(parkedEscape)?.(view) === true;
}

export const noteCaret = [
  parked,
  Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.target !== view.contentDOM || event.isComposing || view.composing) return false;
      if (event.key === 'Escape') {
        if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
        const vim = getCM(view)?.state.vim;
        if (vim?.insertMode) {
          // Cancel the visible or pending popup, but let this same keystroke
          // exit Insert through Vim. It must not also park the caret.
          closeCompletion(view);
          return false;
        }
        if (closeCompletion(view)) return true;
        if (searchPanelOpen(view.state)) return false;
        if (vim?.visualMode) {
          // Let the adapter finish exiting Visual and settle the head.
          queueMicrotask(() => { if (view.dom.isConnected) parkCaret(view); });
          return false;
        }
        if (vim?.inputState.operator || vim?.inputState.keyBuffer.length || vim?.status) return false;
        if (event.repeat) return true;
        if (caretParked(view.state)) handleParkedEscape(event, view);
        else parkCaret(view);
        return true;
      }
      if (!caretParked(view.state)) return false;
      // Pass the first motion (including Vim prefixes) or edit through to
      // the normal key handlers. Leave shortcuts and Shift-Tab alone.
      if (!event.metaKey && !event.ctrlKey && !event.altKey &&
          (navigationKey(event.key) || event.key.length === 1 || event.key === 'Backspace' || event.key === 'Delete')) resume(view);
      return false;
    },
  })),
  EditorView.domEventObservers({
    click(event, view) {
      // A click at the existing head may not produce a selection transaction.
      // Don't wake up for controls or for clicks on rendered widgets.
      if (event.button === 0 && view.hasFocus && event.target instanceof Element &&
          event.target.closest('.cm-line') && !event.target.closest('[contenteditable=false], [role=link], button')) resume(view);
    },
  }),
  ViewPlugin.define(view => {
    const doc = view.dom.ownerDocument;
    const restoreKey = (event: KeyboardEvent) => {
      if (event.target !== view.contentDOM || event.defaultPrevented || event.isComposing || view.composing ||
          !caretParked(view.state) || !resumeOnly(event)) return;
      // CodeMirror can reserve Tab for focus traversal after Escape, before
      // calling extension handlers. While parked, plain Tab restores editing;
      // Shift-Tab still lets keyboard users leave the editor.
      event.preventDefault();
      if (event.key === 'Tab') view.setTabFocusMode(false);
      resume(view);
    };
    const enterContent = () => {
      if (!caretParked(view.state) || focusingParked.has(view)) return;
      queueMicrotask(() => { if (view.dom.isConnected && view.hasFocus) resume(view); });
    };
    const outsideClick = (event: MouseEvent) => {
      if (event.button !== 0 || !view.dom.isConnected || caretParked(view.state) || event.composedPath().includes(view.contentDOM)) return;
      if (event.target instanceof Element && event.target.closest('.cm-panels, .cm-tooltip')) return;
      const cm = getCM(view);
      const vim = cm?.state.vim;
      if (cm && (vim?.insertMode || vim?.visualMode || vim?.status)) Vim.handleKey(cm, '<Esc>', 'user');
      parkCaret(view);
    };
    const unfocusedKey = (event: KeyboardEvent) => {
      // A click on blank chrome can leave focus on the page itself. Never
      // steal keys from a sidebar, search box, dialog, or embed control.
      if (event.defaultPrevented || event.isComposing || view.composing || (event.target !== doc.body && event.target !== view.scrollDOM) || !view.dom.isConnected ||
          !caretParked(view.state) || doc.querySelector('dialog[open]') || view.dom.closest('[inert]')) return;
      if (event.key === 'Escape' && handleParkedEscape(event, view)) {
        event.preventDefault();
        return;
      }
      const restore = resumeOnly(event);
      if (!restore && (event.metaKey || event.ctrlKey || event.altKey ||
          !(navigationKey(event.key) || (getCM(view) && event.key.length === 1)))) return;
      event.preventDefault();
      resume(view);
      view.focus();
      if (!restore) view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', event));
    };
    view.contentDOM.addEventListener('keydown', restoreKey, true);
    view.contentDOM.addEventListener('focus', enterContent);
    doc.addEventListener('click', outsideClick, true);
    doc.addEventListener('keydown', unfocusedKey);
    return { destroy() {
      view.contentDOM.removeEventListener('keydown', restoreKey, true);
      view.contentDOM.removeEventListener('focus', enterContent);
      doc.removeEventListener('click', outsideClick, true);
      doc.removeEventListener('keydown', unfocusedKey);
    } };
  }),
];
