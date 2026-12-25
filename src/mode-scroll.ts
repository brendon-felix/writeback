import { BlockType, EditorView } from '@codemirror/view';
import type { EditorState } from '@codemirror/state';
import { editorScrollMargins, stopSmoothScroll } from './smooth-scroll';

// Source and Live Preview lay the same text out at different heights. Keep one
// character at the same place on screen: the caret if visible, else mid-view.
interface Anchor { pos: number; y: number; top: boolean }
interface Aligned { anchor: Anchor; state: EditorState; scroll: number; width: number; height: number }

const aligned = new WeakMap<EditorView, Aligned>();
const pins = new WeakMap<EditorView, () => void>();
// Images, embeds and focus changes can still move lines just after the switch.
const settleMs = 400;

const sameText = (a: EditorState, b: EditorState) => a.doc.eq(b.doc) && a.selection.eq(b.selection);

/** The rendered table, image, properties, etc. standing in for the source at `pos`. */
function widgetAt(view: EditorView, pos: number) {
  const block = view.lineBlockAt(pos);
  const parts = Array.isArray(block.type) ? block.type : [block];
  return parts.find(part => part.type === BlockType.WidgetRange && part.from <= pos && part.to >= pos);
}

/** Vertical centre of the row holding `pos`, relative to the scroller. */
function rowCentre(view: EditorView, pos: number) {
  const origin = view.scrollDOM.getBoundingClientRect().top;
  const widget = widgetAt(view, pos);
  if (widget) {
    const { doc } = view.state;
    const first = doc.lineAt(widget.from).number, last = doc.lineAt(widget.to).number;
    const part = (doc.lineAt(pos).number - first + .5) / (last - first + 1);
    return view.documentTop + widget.top + widget.height * part - origin;
  }
  const rect = view.coordsAtPos(pos, 1);
  if (rect) return (rect.top + rect.bottom) / 2 - origin;
  const block = view.lineBlockAt(pos);
  return view.documentTop + (block.top + block.bottom) / 2 - origin;
}

function chooseAnchor(view: EditorView): Anchor {
  const { scrollDOM: scroller, state } = view;
  const { clientHeight, clientWidth, scrollTop } = scroller;
  const last = aligned.get(view);
  // Switching straight back must return to the starting position, even if the
  // other mode was too short to line up exactly.
  if (last && sameText(last.state, state) && Math.abs(last.scroll - scrollTop) < 2 && last.width === clientWidth && last.height === clientHeight) return last.anchor;
  const head = state.selection.main.head;
  const caret = rowCentre(view, head);
  if (caret >= Math.min(editorScrollMargins.top, scrollTop) && caret <= clientHeight - Math.min(editorScrollMargins.bottom, clientHeight / 4)) return { pos: head, y: caret, top: false };
  if (scrollTop < 2) return { pos: 0, y: 0, top: true };
  const bounds = scroller.getBoundingClientRect();
  const middle = bounds.top + clientHeight / 2;
  const height = middle - view.documentTop;
  const block = view.lineBlockAtHeight(height);
  const widget = (Array.isArray(block.type) ? block.type : [block])
    .find(part => part.type === BlockType.WidgetRange && part.top <= height && part.bottom >= height);
  let pos: number;
  if (widget) {
    const first = state.doc.lineAt(widget.from).number, count = state.doc.lineAt(widget.to).number - first + 1;
    const part = (height - widget.top) / Math.max(1, widget.height);
    pos = Math.max(widget.from, state.doc.line(first + Math.min(count - 1, Math.floor(part * count))).from);
  } else pos = view.posAtCoords({ x: view.contentDOM.getBoundingClientRect().left + parseFloat(getComputedStyle(view.contentDOM).paddingLeft || '0') + 8, y: middle }, false);
  return { pos, y: rowCentre(view, pos), top: false };
}

function align(view: EditorView, anchor: Anchor) {
  const { scrollDOM: scroller } = view;
  if (anchor.top) scroller.scrollTop = 0;
  else for (let pass = 0; pass < 6; pass++) {
    // Reading coordinates flushes the pending measure, so estimated heights
    // near the new position become real ones on each pass.
    view.requestMeasure();
    const off = rowCentre(view, anchor.pos) - anchor.y;
    if (Math.abs(off) < 1) break;
    const before = scroller.scrollTop;
    scroller.scrollTop = before + off;
    if (Math.abs(scroller.scrollTop - before) < .5) break;
  }
  aligned.set(view, { anchor, state: view.state, scroll: scroller.scrollTop, width: scroller.clientWidth, height: scroller.clientHeight });
}

/** Run a display-mode change, keeping the visible text where it was on screen. */
export function keepLinesInPlace(view: EditorView, change: () => void) {
  pins.get(view)?.();
  stopSmoothScroll(view);
  if (!view.scrollDOM.clientHeight) { change(); return; }
  const anchor = chooseAnchor(view);
  change();
  if (!anchor.top) view.dispatch({ effects: EditorView.scrollIntoView(anchor.pos, { y: 'center' }) });
  align(view, anchor);

  const win = view.dom.ownerDocument.defaultView!;
  const { state } = view;
  const until = win.performance.now() + settleMs;
  const events = ['wheel', 'pointerdown', 'touchstart', 'keydown'];
  let frame = 0;
  const stop = () => {
    win.cancelAnimationFrame(frame);
    for (const name of events) win.removeEventListener(name, stop, true);
    if (pins.get(view) === stop) pins.delete(view);
  };
  const step = () => {
    if (!view.dom.isConnected || !sameText(view.state, state) || win.performance.now() > until) { stop(); return; }
    align(view, anchor);
    frame = win.requestAnimationFrame(step);
  };
  for (const name of events) win.addEventListener(name, stop, { capture: true, passive: true });
  pins.set(view, stop);
  frame = win.requestAnimationFrame(step);
}
