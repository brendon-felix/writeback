import { foldEffect, unfoldEffect } from '@codemirror/language';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';

type Fold = { from: number; to: number };
type Row = { node: HTMLElement; rect: DOMRect; from: number };
const timing = { duration: 180, easing: 'cubic-bezier(.215,.61,.355,1)', fill: 'both' } as const;

function layout(view: EditorView, fold: Fold, capture: boolean) {
  const scroller = view.scrollDOM;
  const viewport = scroller.getBoundingClientRect();
  // CodeMirror only mounts lines near the viewport. Never traverse the document
  // or make a ghost for content the user couldn't see.
  const rows: Row[] = [];
  for (const child of view.contentDOM.children) {
    if (!child.classList.contains('cm-line')) continue;
    const rect = child.getBoundingClientRect();
    if (rect.height && rect.bottom >= viewport.top && rect.top < viewport.bottom) {
      rows.push({ node: child as HTMLElement, rect, from: view.posAtDOM(child) });
    }
  }
  const header = rows.find(row => row.from === view.state.doc.lineAt(fold.from).from);
  if (!header) return;
  const top = header.rect.bottom;
  const body = rows.filter(row => row.from > fold.from && row.from <= fold.to);
  const height = Math.min(viewport.bottom, body.at(-1)?.rect.bottom ?? top) - top;
  const ghosts = capture && height > 0 ? body.map(row => ({
    node: row.node.cloneNode(true) as HTMLElement,
    left: row.rect.left - viewport.left + scroller.scrollLeft - scroller.clientLeft,
    top: row.rect.top - top,
    width: row.rect.width,
  })) : [];
  return { top, height, ghosts, viewport, body, later: rows.filter(row => row.from > fold.to), scroll: scroller.scrollTop };
}

class FoldSlide {
  private stop: (() => void) | undefined;
  private generation = 0;

  constructor(private view: EditorView) {}

  cancel() {
    this.generation++;
    this.stop?.();
    this.stop = undefined;
  }

  update(update: ViewUpdate) {
    const effects = update.transactions.flatMap(tr => tr.effects.filter(effect => effect.is(foldEffect) || effect.is(unfoldEffect)));
    if (update.docChanged || (update.selectionSet && !effects.length)) this.cancel();
    if (!effects.length) return;
    this.cancel();
    const fold = effects[0];
    const win = this.view.dom.ownerDocument.defaultView;
    if (effects.length !== 1 || update.docChanged || !win?.matchMedia || win.matchMedia('(prefers-reduced-motion: reduce)').matches
      || typeof this.view.dom.animate !== 'function') return;
    const closing = fold.is(foldEffect);
    const range = fold.value;
    const selection = update.state.selection.ranges;
    const below = selection.every(rangeSelection => rangeSelection.from > range.to);
    // A selection spanning both sides of the fold is drawn as a single path;
    // don't move one end of that path independently of the other.
    if (!below && !selection.every(rangeSelection => rangeSelection.to <= range.from)) return;
    const generation = this.generation;
    const scroller = this.view.scrollDOM;
    const scroll = scroller.scrollTop;
    // ViewPlugin updates run before CodeMirror redraws the lines. Clone the
    // outgoing rows here; for opening, take the snapshot after the redraw.
    const before = closing ? layout(this.view, range, true) : undefined;
    if (closing && (!before || before.height < 1)) return;
    this.view.requestMeasure({
      read: view => generation === this.generation ? layout(view, range, !closing) : undefined,
      write: after => {
        if (generation !== this.generation || !after || Math.abs(after.scroll - scroll) > 2) return;
        const expanded = before ?? after;
        if (expanded.height < 1 || (!expanded.ghosts.length && !after.later.length)) return;
        const height = expanded.height;
        const overlay = this.view.dom.ownerDocument.createElement('div');
        overlay.className = 'wb-fold-slide';
        overlay.inert = true;
        overlay.setAttribute('aria-hidden', 'true');
        overlay.style.top = `${after.top - after.viewport.top + after.scroll - scroller.clientTop}px`;
        overlay.style.width = `${scroller.clientWidth}px`;
        for (const ghost of expanded.ghosts) {
          Object.assign(ghost.node.style, { position: 'absolute', top: `${ghost.top}px`, left: `${ghost.left}px`, width: `${ghost.width}px` });
          overlay.append(ghost.node);
        }
        scroller.append(overlay);
        const slide = overlay.animate(closing ? [{ height: `${height}px` }, { height: '0px' }] : [{ height: '0px' }, { height: `${height}px` }], timing);
        const moving: Element[] = after.later.map(row => row.node);
        if (below) moving.push(...this.view.scrollDOM.querySelectorAll('.cm-cursorLayer, .wb-selection-layer'));
        const shift = moving.map(node => node.animate([{ translate: `0 ${closing ? height : -height}px` }, { translate: '0 0' }], timing));
        const hidden = closing ? [] : after.body.map(row => row.node.animate([{ opacity: 0 }, { opacity: 0 }], timing));
        const stop = () => {
          overlay.remove();
          for (const animation of [slide, ...shift, ...hidden]) animation.cancel();
          if (this.stop === stop) this.stop = undefined;
        };
        this.stop = stop;
        slide.finished.then(stop, stop);
      },
    });
  }

  scrolled() { if (this.stop) this.cancel(); }
  destroy() { this.cancel(); }
}

export const foldSlide = ViewPlugin.fromClass(FoldSlide, {
  eventObservers: {
    scroll() { this.scrolled(); },
    pointerdown() { this.cancel(); },
    keydown() { this.cancel(); },
    wheel() { this.cancel(); },
  },
});