import { completionStatus } from '@codemirror/autocomplete';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import { searchPanelOpen } from '@codemirror/search';
import { type EditorState, Prec, StateEffect, Text } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { AiGhostWidget } from './ai-ghost';
import { caretTrigger } from './caret-completions';
import { frontmatterEnd } from './frontmatter';
import { caretParked } from './note-caret';

export type AiMode = 'off' | 'manual' | 'automatic';
export type AiContext = { prefix: string; suffix: string };
export type AiEditorOptions = {
  mode: () => AiMode;
  allowed: () => boolean;
  generation?: () => number;
  request: (context: AiContext) => Promise<string | null>;
  isLive: (state: EditorState) => boolean;
  report: (message: string) => void;
};

const debounceMs = 450;
const literal = /^(?:InlineCode|FencedCode|CodeBlock|HTMLBlock|HTMLTag|InlineHtmlSpan|Comment|CommentBlock|ObsidianComment|ObsidianCommentBlock|WikiLink|WikiEmbed|IncompleteWikiLink|Link|Image|Autolink|URL|MathInline|MathDisplay|Table)$/;

export function completionContext(state: EditorState, explicit: boolean): AiContext | undefined {
  const { doc, selection } = state;
  const pos = selection.main.head;
  if (state.readOnly || selection.ranges.length !== 1 || !selection.main.empty || caretTrigger(state, pos)) return;
  const body = frontmatterEnd(doc);
  if (pos < body || (!body && /^\uFEFF?---[\t ]*$/.test(doc.line(1).text))) return;
  const line = doc.lineAt(pos);
  const left = line.text.slice(0, pos - line.from);
  if (!explicit && (pos !== line.to || !/[\p{L}\p{N}]/u.test(left) || left.trim().length < 8)) return;
  if (/\[\[[^\]\n]*$|\]\([^()]*$|(?:^|\s)#{1,6}$|==$/u.test(left)) return;
  // Don't guess at syntax outside the portion Lezer has managed to parse.
  const tree = ensureSyntaxTree(state, pos, 20);
  if (!tree) return;
  for (let node = tree.resolveInner(pos, -1); node; node = node.parent!) {
    if (literal.test(node.name) && (pos < node.to || /^(?:FencedCode|CodeBlock|HTMLBlock|CommentBlock|ObsidianCommentBlock|Table)$/.test(node.name))) return;
  }
  let start = Math.max(body, pos - 6000);
  let end = Math.min(doc.length, pos + 1500);
  const lowSurrogate = /^[\uDC00-\uDFFF]/u;
  if (lowSurrogate.test(doc.sliceString(start, start + 1))) start++;
  if (lowSurrogate.test(doc.sliceString(end, end + 1))) end--;
  return { prefix: doc.sliceString(start, pos), suffix: doc.sliceString(pos, end) };
}

export function safeAiInsertion(text: string | null, context: AiContext): string | undefined {
  if (!text || text.length > 4096) return;
  const insertion = text.replace(/\r\n?/g, '\n');
  if (!insertion.trim() || insertion.split('\n').length > 12 || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(insertion)) return;
  const existing = context.suffix.trimStart();
  if (existing && (existing.startsWith(insertion.trim()) || (existing.length > 8 && insertion.trimEnd().endsWith(existing)))) return;
  return insertion;
}

type Snapshot = { doc: Text; pos: number; generation: number };
type Prediction = Snapshot & { text: string; live: boolean };
type Request = Snapshot & { explicit: boolean };
const paint = StateEffect.define<Prediction | undefined>();
const controllers = new WeakMap<EditorView, CompletionController>();

export function requestAiCompletion(view: EditorView): boolean {
  return controllers.get(view)?.request(true) ?? false;
}

class CompletionController {
  decorations = Decoration.none;
  private shown?: Prediction;
  private wanted?: Request;
  private timer?: ReturnType<typeof setTimeout>;
  private busy = false;
  private focusedWindow = true;
  private dead = false;
  private vim?: NonNullable<ReturnType<typeof getCM>>;

  constructor(private view: EditorView, private options: AiEditorOptions) {
    controllers.set(view, this);
    view.dom.ownerDocument.defaultView?.addEventListener('blur', this.windowBlur);
    view.dom.ownerDocument.defaultView?.addEventListener('focus', this.windowFocus);
    queueMicrotask(() => { if (!this.dead) this.observeVim(); });
  }

  private observeVim() {
    const cm = getCM(this.view) ?? undefined;
    if (cm === this.vim) return;
    this.vim?.off('vim-mode-change', this.vimChanged);
    this.vim = cm;
    this.vim?.on('vim-mode-change', this.vimChanged);
  }

  private vimChanged = () => {
    // Vim can enter a temporary Normal mode without an editor transaction.
    // Drop acceptance synchronously; repaint after any current CM update.
    this.invalidate();
    if (!this.shown) return;
    this.shown = undefined;
    queueMicrotask(() => { if (!this.dead && !this.shown) this.view.dispatch({ effects: paint.of(undefined) }); });
  };

  private windowFocus = () => { this.focusedWindow = true; };
  private windowBlur = () => { this.focusedWindow = false; this.dismiss(); };

  destroy() {
    this.dead = true;
    this.invalidate();
    const win = this.view.dom.ownerDocument.defaultView;
    win?.removeEventListener('blur', this.windowBlur);
    win?.removeEventListener('focus', this.windowFocus);
    this.vim?.off('vim-mode-change', this.vimChanged);
    controllers.delete(this.view);
  }

  private eligible() {
    const { view } = this;
    const cm = getCM(view);
    const vim = cm?.state.vim;
    const { selection } = view.state;
    return !this.dead && this.focusedWindow && view.dom.ownerDocument.hasFocus() && view.hasFocus &&
      !view.composing && !view.state.readOnly && !caretParked(view.state) && selection.ranges.length === 1 && selection.main.empty &&
      (!vim || (vim.insertMode && !cm?.state.overwrite)) && completionStatus(view.state) !== 'active' &&
      !searchPanelOpen(view.state) && this.options.allowed();
  }

  private valid(item: Request | Prediction) {
    return this.eligible() && this.options.mode() !== 'off' && item.generation === (this.options.generation?.() ?? 0) &&
      item.doc === this.view.state.doc && item.pos === this.view.state.selection.main.head;
  }

  private invalidate() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.wanted = undefined;
  }

  dismiss() {
    const visible = !!this.shown;
    this.invalidate();
    if (visible && !this.dead) this.view.dispatch({ effects: paint.of(undefined) });
    return visible;
  }

  request(explicit: boolean) {
    const mode = this.options.mode();
    if (!this.eligible() || mode === 'off' || (!explicit && mode !== 'automatic')) return false;
    if (explicit && !completionContext(this.view.state, true)) return false;
    const { doc, selection } = this.view.state;
    const next = { doc, pos: selection.main.head, generation: this.options.generation?.() ?? 0, explicit };
    if (explicit && this.wanted?.explicit && this.wanted.doc === next.doc && this.wanted.pos === next.pos && this.wanted.generation === next.generation) return true;
    if (explicit && this.shown) this.dismiss();
    else this.invalidate();
    this.wanted = next;
    // Never dispatch inside CodeMirror's current update. Native calls are
    // single-flight per mounted editor, with only the latest draft queued.
    this.timer = setTimeout(() => { this.timer = undefined; void this.launch(); }, explicit ? 0 : debounceMs);
    return true;
  }

  private async launch() {
    const { wanted, view } = this;
    if (this.busy || this.timer || !wanted || !this.valid(wanted)) return;
    const context = completionContext(view.state, wanted.explicit);
    if (!context) { this.wanted = undefined; return; }
    this.busy = true;
    try {
      const text = safeAiInsertion(await this.options.request(context), context);
      if (this.wanted !== wanted || !this.valid(wanted)) return;
      if (text) {
        const effects: StateEffect<unknown>[] = [paint.of({ ...wanted, text, live: this.options.isLive(view.state) })];
        if (wanted.explicit) effects.push(EditorView.announce.of(`AI suggestion: ${text.trim().slice(0, 160)}. Tab to accept, Escape to dismiss.`));
        view.dispatch({ effects });
      }
      if (text || wanted.explicit) this.options.report(text ? '' : 'No AI completion returned.');
    } catch (reason) {
      if (this.wanted === wanted && this.valid(wanted)) this.options.report(String(reason));
    } finally {
      this.busy = false;
      if (this.wanted === wanted) this.wanted = undefined;
      else void this.launch();
    }
  }

  accept() {
    const item = this.shown;
    if (!item) return false;
    if (!this.valid(item)) { this.dismiss(); return false; }
    const insert = Text.of(item.text.split('\n'));
    this.view.dispatch({ changes: { from: item.pos, insert }, selection: { anchor: item.pos + insert.length },
      userEvent: 'input.aiCompletion', annotations: isolateHistory.of('full'), scrollIntoView: true });
    return true;
  }

  private afterMatchingInput(update: ViewUpdate, item: Prediction): Prediction | undefined {
    if (item.doc !== update.startState.doc) return;
    let typed = '';
    let changes = 0;
    update.changes.iterChanges((from, to, _newFrom, _newTo, inserted) => {
      changes++;
      if (from === item.pos && to === from) typed = inserted.toString();
    });
    if (changes !== 1 || !typed || !item.text.startsWith(typed)) return;
    const remainder = { ...item, doc: update.state.doc, pos: item.pos + typed.length, text: item.text.slice(typed.length) };
    if (this.valid(remainder)) return remainder;
  }

  private show(item?: Prediction) {
    this.shown = item;
    this.decorations = item ? Decoration.set([
      Decoration.widget({ widget: new AiGhostWidget(item.text, item.live, item.pos === item.doc.lineAt(item.pos).from), side: 1 }).range(item.pos),
    ]) : Decoration.none;
  }

  update(update: ViewUpdate) {
    this.observeVim();
    // Autosave can refresh the wiki catalog (an editor reconfiguration)
    // without changing the text, caret, or preview mode. Keep predictions
    // and pending requests valid through those background updates.
    const selectionChanged = !update.startState.selection.eq(update.state.selection);
    const previewChanged = this.options.isLive(update.startState) !== this.options.isLive(update.state);
    const edits = update.transactions.filter(tr => tr.docChanged);
    const isTyping = (tr: (typeof edits)[number]) => tr.isUserEvent('input.type') && !tr.isUserEvent('input.type.compose');
    const remainder = this.shown && edits.length && edits.every(isTyping) && !previewChanged
      ? this.afterMatchingInput(update, this.shown) : undefined;
    if (update.docChanged || selectionChanged || previewChanged || !this.eligible() || (this.shown && !this.valid(this.shown))) {
      this.invalidate();
      this.show(remainder?.text ? remainder : undefined);
    }
    for (const tr of update.transactions) for (const effect of tr.effects) {
      if (effect.is(paint)) this.show(effect.value);
    }
    // Matching input consumes the existing prediction, even when it uses up
    // all the ghost text. Only other typing can request a new prediction.
    if (!remainder && edits.some(isTyping)) this.request(false);
  }
}

export function aiCompletions(options: AiEditorOptions) {
  return [
    ViewPlugin.define(view => new CompletionController(view, options), { decorations: controller => controller.decorations }),
    Prec.highest(EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.target !== view.contentDOM || event.isComposing || view.composing) return false;
        const controller = controllers.get(view);
        if (!controller) return false;
        const mac = /Mac|iPhone|iPad/.test(view.dom.ownerDocument.defaultView?.navigator.platform ?? '');
        if (event.key === 'Enter' && event.shiftKey && !event.altKey && (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey)) {
          return !event.repeat && controller.request(true);
        }
        if (event.shiftKey || event.metaKey || event.ctrlKey || event.altKey || event.repeat) return false;
        if (event.key === 'Tab') return controller.accept();
        if (event.key === 'Escape') {
          const visible = controller.dismiss();
          // In Vim, let this Escape exit Insert mode as usual.
          return visible && !getCM(view)?.state.vim?.insertMode;
        }
        return false;
      },
      compositionstart(_event, view) { controllers.get(view)?.dismiss(); return false; },
      mousedown(_event, view) { controllers.get(view)?.dismiss(); return false; },
    })),
  ];
}
