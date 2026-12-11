import { Direction, layer, RectangleMarker } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';

type Box = { left: number; right: number; top: number; bottom: number };

// A DOM range can return several overlapping boxes on one row (syntax spans,
// mixed fonts, bidi runs). Join only touching boxes on the same visual row.
function mergeRowBoxes(rects: DOMRectList): Box[] {
  const rows: { top: number; bottom: number; boxes: Box[] }[] = [];
  for (const { left, right, top, bottom } of Array.from(rects)) {
    if (right <= left || bottom <= top) continue;
    const middle = (top + bottom) / 2;
    let row = rows.find(row => middle > row.top && middle < row.bottom
      && (row.top + row.bottom) / 2 > top && (row.top + row.bottom) / 2 < bottom);
    if (!row) rows.push(row = { top, bottom, boxes: [] });
    row.boxes.push({ left, right, top, bottom });
  }
  const merged: Box[] = [];
  for (const row of rows) {
    let previous: Box | undefined;
    for (const box of row.boxes.sort((a, b) => a.left - b.left)) {
      if (previous && box.left <= previous.right + 1) {
        previous.right = Math.max(previous.right, box.right);
        previous.top = Math.min(previous.top, box.top);
        previous.bottom = Math.max(previous.bottom, box.bottom);
      } else merged.push(previous = box);
    }
  }
  return merged;
}

function selectionMarkers(view: EditorView): RectangleMarker[] {
  const selections = view.state.selection.ranges.filter(range => !range.empty);
  if (!selections.length) return [];
  const { scrollDOM, scaleX, scaleY, state } = view;
  const scroller = scrollDOM.getBoundingClientRect();
  const rtl = view.textDirection === Direction.RTL;
  const x = (rtl ? scroller.right - scrollDOM.clientWidth * scaleX : scroller.left) - scrollDOM.scrollLeft * scaleX;
  const y = scroller.top - scrollDOM.scrollTop * scaleY;
  const range = view.dom.ownerDocument.createRange();
  const markers: RectangleMarker[] = [];
  function add(box: Box) {
    const horizontal = 2 * scaleX, vertical = scaleY;
    markers.push(new RectangleMarker('wb-selection', box.left - x - horizontal, box.top - y - vertical,
      box.right - box.left + 2 * horizontal, box.bottom - box.top + 2 * vertical));
  }
  for (const selection of selections) for (const visible of view.visibleRanges) {
    const from = Math.max(selection.from, visible.from), to = Math.min(selection.to, visible.to);
    if (from >= to) continue;
    // Measure one logical line at a time: an across-line DOM range would also
    // return full-width editor divs. Native text rectangles handle soft wraps.
    for (let pos = from; pos < to;) {
      const line = state.doc.lineAt(pos);
      const end = Math.min(to, line.to);
      if (end > pos) {
        const start = view.domAtPos(pos, 1), finish = view.domAtPos(end, -1);
        range.setStart(start.node, start.offset);
        range.setEnd(finish.node, finish.offset);
        for (const box of mergeRowBoxes(range.getClientRects())) add(box);
      } else if (pos === line.to && selection.to > line.to) {
        // A selected newline on its own still gets a short, visible mark.
        const at = view.coordsAtPos(pos, -1);
        if (at) {
          const width = Math.max(3, view.defaultCharacterWidth) * scaleX;
          add({ left: rtl ? at.left - width : at.left, right: rtl ? at.left : at.left + width,
            top: at.top, bottom: at.bottom });
        }
      }
      pos = line.to + 1;
    }
  }
  return markers;
}

export const textSelection = layer({
  above: false,
  class: 'wb-selection-layer',
  markers: selectionMarkers,
  update: update => update.selectionSet || update.docChanged || update.viewportChanged,
});
