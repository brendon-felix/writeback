import { Prec } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';

export const editorScrollMargins = { top: 66, bottom: 64 };
type VimAdapter = NonNullable<ReturnType<typeof getCM>>;
type ScrollStrategy = 'nearest' | 'start' | 'end' | 'center';

class SmoothScroll {
  private win: Window;
  private motion?: MediaQueryList;
  private target: number | undefined;
  private frame = 0;
  private keyboard = false;
  private reveal = false;
  private revealVersion = 0;
  private cm: VimAdapter | null = null;
  private unbindVim?: () => void;

  constructor(private view: EditorView) {
    this.win = view.dom.ownerDocument.defaultView!;
    this.motion = this.win.matchMedia?.('(prefers-reduced-motion: reduce)');
    view.dom.addEventListener('pointerdown', this.cancel, true);
    view.scrollDOM.addEventListener('wheel', this.wheel, { passive: false });
    this.bindVim();
  }

  private get scroller() { return this.view.scrollDOM; }
  private get reduced() { return this.motion?.matches; }

  keydown(event: KeyboardEvent) {
    if (event.isComposing || event.defaultPrevented || !this.view.contentDOM.contains(event.target as Node)) return;
    this.keyboard = true;
    queueMicrotask(() => { this.keyboard = false; });
  }

  cancel = () => {
    this.win.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.target = undefined;
    this.reveal = false;
    this.revealVersion++;
  };

  private clamp(top: number) {
    return Math.max(0, Math.min(this.scroller.scrollHeight - this.scroller.clientHeight, top));
  }

  private scroll(top: number) {
    const end = this.clamp(top);
    if (this.target === end) return;
    const start = this.scroller.scrollTop;
    this.win.cancelAnimationFrame(this.frame);
    if (this.reduced || Math.abs(end - start) < 1) {
      this.scroller.scrollTop = end;
      this.frame = 0;
      this.target = undefined;
      return;
    }
    this.target = end;
    const began = this.win.performance.now();
    const duration = Math.min(230, 110 + Math.abs(end - start) * .16);
    const step = (now: number) => {
      const progress = this.reduced ? 1 : Math.max(0, Math.min(1, (now - began) / duration));
      this.scroller.scrollTop = start + (this.clamp(end) - start) * (1 - (1 - progress) ** 3);
      if (progress === 1) {
        this.frame = 0;
        this.target = undefined;
      } else this.frame = this.win.requestAnimationFrame(step);
    };
    this.frame = this.win.requestAnimationFrame(step);
  }

  wheel = (event: WheelEvent, fromHeader = false) => {
    // Pixel wheels (especially trackpads with momentum) already deliver a
    // smooth stream. Leave them to the browser rather than adding latency.
    const mode = event.deltaMode;
    if (event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    if (mode === 0 || !event.deltaY || event.deltaX || !event.cancelable) {
      this.cancel();
      if (fromHeader) {
        event.preventDefault();
        const unit = mode === 1 ? this.view.defaultLineHeight : mode === 2 ? this.scroller.clientHeight : 1;
        this.scroller.scrollBy(event.deltaX * unit, event.deltaY * unit);
      }
      return;
    }
    event.preventDefault();
    this.reveal = false;
    this.revealVersion++;
    const unit = mode === 1 ? this.view.defaultLineHeight : this.scroller.clientHeight;
    const pending = this.target ?? this.scroller.scrollTop;
    // Opposite wheel input should respond immediately, not first traverse
    // the unplayed remainder of the prior direction.
    const start = (pending - this.scroller.scrollTop) * event.deltaY < 0 ? this.scroller.scrollTop : pending;
    this.scroll(start + event.deltaY * unit);
  };

  private bindVim() {
    const cm = getCM(this.view);
    if (cm === this.cm) return;
    this.unbindVim?.();
    this.cm = cm;
    if (!cm) { this.unbindVim = undefined; return; }
    const { scrollTo, getScrollInfo } = cm;
    cm.scrollTo = (x, y) => {
      if (!this.keyboard || y == null || !Number.isFinite(y)) { scrollTo.call(cm, x, y); return; }
      if (x != null) scrollTo.call(cm, x, null);
      this.scroll(y);
    };
    // Let successive Vim scroll commands accumulate against the destination
    // rather than losing part of each motion while the animation catches up.
    cm.getScrollInfo = () => {
      const info = getScrollInfo.call(cm);
      if (this.keyboard && this.target !== undefined) info.top = this.target;
      return info;
    };
    this.unbindVim = () => { cm.scrollTo = scrollTo; cm.getScrollInfo = getScrollInfo; };
  }

  update(update: ViewUpdate) {
    this.bindVim();
    if (update.docChanged || !this.keyboard && !update.state.selection.eq(update.startState.selection)) this.cancel();
    if (update.transactions.some(tr => tr.scrollIntoView)) {
      this.reveal = this.keyboard && !update.docChanged;
      if (!this.reveal) this.cancel();
    }
  }

  revealCaret(head: number, assoc: -1 | 1, strategy: ScrollStrategy, margin: number) {
    if (!this.reveal) return false;
    this.reveal = false;
    const scroller = this.scroller;
    if (this.reduced || scroller.scrollWidth > scroller.clientWidth + 2) { this.cancel(); return false; }
    const version = ++this.revealVersion;
    // CodeMirror invokes scroll handlers in its write phase. Read geometry in
    // the next measure pass, after the target's rendered lines are available.
    this.view.requestMeasure({
      read: view => {
        if (version !== this.revealVersion) return;
        const bounds = scroller.getBoundingClientRect();
        const coords = view.coordsAtPos(head, assoc);
        const rect = coords ?? (() => {
          const block = view.lineBlockAt(head);
          const top = view.documentTop;
          return { top: top + block.top, bottom: top + block.bottom };
        })();
        const { top, bottom } = rect;
        const current = scroller.scrollTop;
        const room = Math.max(0, (scroller.clientHeight - (bottom - top)) / 2);
        const upper = current + top - bounds.top - Math.min(room, editorScrollMargins.top + margin);
        const lower = current + bottom - bounds.top - scroller.clientHeight + Math.min(room, editorScrollMargins.bottom + margin);
        if (strategy === 'start') return upper;
        if (strategy === 'end') return lower;
        if (strategy === 'center') return (lower + upper) / 2;
        return Math.max(lower, Math.min(upper, this.target ?? current));
      },
      write: top => { if (top !== undefined && version === this.revealVersion) this.scroll(top); },
    });
    return true;
  }

  destroy() {
    this.cancel();
    this.unbindVim?.();
    this.view.dom.removeEventListener('pointerdown', this.cancel, true);
    this.scroller.removeEventListener('wheel', this.wheel);
  }
}

const animation = ViewPlugin.fromClass(SmoothScroll);
export const smoothScroll = [
  animation,
  Prec.highest(EditorView.domEventHandlers({
    keydown(event, view) { view.plugin(animation)?.keydown(event); return false; },
  })),
  EditorView.scrollHandler.of((view, range, options) => {
    const side = range.assoc < 0 || (!range.assoc && range.head > range.anchor) ? -1 : 1;
    return view.plugin(animation)?.revealCaret(range.head, side, options.y, options.yMargin) ?? false;
  }),
];

export function scrollEditorHeader(view: EditorView, event: WheelEvent) {
  view.plugin(animation)?.wheel(event, true);
}

export function stopSmoothScroll(view: EditorView) {
  view.plugin(animation)?.cancel();
}
