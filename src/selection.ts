import { Direction, layer } from '@codemirror/view';
import type { EditorView, LayerMarker } from '@codemirror/view';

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

type Point = [number, number];

// Like Zed's HighlightedRange, trace the stepped outer edge and round the
// turns. The fill has no seams, even where one row is much shorter than next.
function contour(rows: Box[], radius: number): string {
  const points: Point[] = [];
  for (const { right, top, bottom } of rows) points.push([right, top], [right, bottom]);
  for (const { left, top, bottom } of [...rows].reverse()) points.push([left, bottom], [left, top]);
  const unique = points.filter(([x, y], i) => {
    const [px, py] = points[(i + points.length - 1) % points.length];
    return x !== px || y !== py;
  });
  const corners = unique.map((b, i) => {
    const a = unique[(i + unique.length - 1) % unique.length], c = unique[(i + 1) % unique.length];
    const step = (p: Point) => {
      const dx = p[0] - b[0], dy = p[1] - b[1];
      const length = Math.hypot(dx, dy), d = Math.min(radius, length / 2) / length;
      return `${b[0] + dx * d} ${b[1] + dy * d}`;
    };
    return `${step(a)} Q ${b.join(' ')} ${step(c)}`;
  });
  return `M ${corners.join(' L ')} Z`;
}

class SelectionShape implements LayerMarker {
  constructor(readonly document: Document, readonly path: string) {}
  eq(other: LayerMarker): boolean { return other instanceof SelectionShape && this.path === other.path; }
  draw() {
    const ns = 'http://www.w3.org/2000/svg';
    const marker = this.document.createElement('div');
    marker.className = 'wb-selection';
    const svg = this.document.createElementNS(ns, 'svg');
    const path = this.document.createElementNS(ns, 'path');
    path.setAttribute('d', this.path);
    svg.append(path);
    marker.append(svg);
    return marker;
  }
  update(dom: HTMLElement) {
    dom.firstElementChild?.firstElementChild?.setAttribute('d', this.path);
    return true;
  }
}

function selectionMarkers(view: EditorView): LayerMarker[] {
  const selections = view.state.selection.ranges.filter(range => !range.empty);
  if (!selections.length) return [];
  const { scrollDOM, scaleX, scaleY, state } = view;
  const scroller = scrollDOM.getBoundingClientRect();
  const rtl = view.textDirection === Direction.RTL;
  const x = (rtl ? scroller.right - scrollDOM.clientWidth * scaleX : scroller.left) - scrollDOM.scrollLeft * scaleX;
  const y = scroller.top - scrollDOM.scrollTop * scaleY;
  const range = view.dom.ownerDocument.createRange();
  const markers: LayerMarker[] = [];
  for (const selection of selections) {
    const groups: Box[][] = [];
    let rows: Box[] = [];
    function add(box: Box) {
      const next = { left: box.left - x - 2 * scaleX, right: box.right - x + 2 * scaleX,
        top: box.top - y - scaleY, bottom: box.bottom - y + scaleY };
      const last = rows.at(-1);
      if (last && next.top > last.top && next.bottom > last.bottom
          && next.top - last.bottom <= view.defaultLineHeight * scaleY * .75
          && Math.min(last.right, next.right) - Math.max(last.left, next.left) > 2 * scaleX) {
        last.bottom = next.top = (last.bottom + next.top) / 2;
      } else {
        groups.push(rows = []);
      }
      rows.push(next);
    }
    for (const visible of view.visibleRanges) {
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
    if (groups.length) markers.push(new SelectionShape(view.dom.ownerDocument,
      groups.map(rows => contour(rows, 5 * Math.min(scaleX, scaleY))).join(' ')));
  }
  return markers;
}

export const textSelection = layer({
  above: false,
  class: 'wb-selection-layer',
  markers: selectionMarkers,
  update: update => update.selectionSet || update.docChanged || update.viewportChanged,
});
