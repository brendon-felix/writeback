import { isolateHistory } from '@codemirror/commands';
import { Annotation, EditorState, type Extension, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

const pressEdit = Annotation.define<KeyboardEvent>();
const trackerForState = new WeakMap<EditorState, RepeatHistory>();
const physicalKey = (event: KeyboardEvent) => event.code || event.key;

class RepeatHistory {
  press?: KeyboardEvent;
  keydown?: KeyboardEvent;
  lastEdit?: KeyboardEvent;

  constructor(readonly view: EditorView) { trackerForState.set(view.state, this); }

  update(update: ViewUpdate) {
    for (const tr of update.transactions) {
      if (tr.docChanged || tr.annotation(isolateHistory)) this.lastEdit = tr.annotation(pressEdit);
    }
    trackerForState.set(update.state, this);
  }

  reset() { this.press = this.keydown = undefined; }
}

const trackRepeat = ViewPlugin.fromClass(RepeatHistory, { eventObservers: {
  keydown(event, view) {
    const mode = getCM(view)?.state.vim;
    if (!mode || mode.insertMode || event.isComposing) return this.reset();
    const press = this.press;
    if (!event.repeat || !press || physicalKey(press) !== physicalKey(event) || press.key !== event.key ||
      press.shiftKey !== event.shiftKey || press.ctrlKey !== event.ctrlKey ||
      press.altKey !== event.altKey || press.metaKey !== event.metaKey) this.press = event;
    this.keydown = event;
  },
  keyup(event) {
    if (this.press && physicalKey(this.press) === physicalKey(event)) this.reset();
  },
  blur() { this.reset(); },
  pointerdown() { this.reset(); },
} });

export const vimRepeatHistory: Extension = [trackRepeat, EditorState.transactionFilter.of(tr => {
  if (!tr.docChanged || tr.annotation(Transaction.addToHistory) === false || tr.annotation(isolateHistory)) return tr;
  const tracker = trackerForState.get(tr.startState);
  const press = tracker?.press;
  // Only include Vim commands dispatched synchronously by the current keydown.
  if (!press || !tracker?.keydown?.eventPhase || !getCM(tracker.view)?.curOp?.isVimOp) return tr;
  if (tracker.lastEdit === press) {
    // Vim uses this event to join edits within a command. Reuse it across
    // repeats so neither the initial OS delay nor edit adjacency splits a hold.
    return [{ userEvent: 'input.type.compose', annotations: pressEdit.of(press) }, tr];
  }
  return [{
    userEvent: tr.annotation(Transaction.userEvent) === 'input.type.compose' ? 'input.type.compose.start' : undefined,
    annotations: [pressEdit.of(press), isolateHistory.of('before')],
  }, tr];
})];
