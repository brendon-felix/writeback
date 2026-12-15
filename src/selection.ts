import { Direction, RectangleMarker, layer } from '@codemirror/view';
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

function layerOrigin({ scrollDOM, scaleX, scaleY, textDirection }: EditorView) {
  const scroller = scrollDOM.getBoundingClientRect();
  const rtl = textDirection === Direction.RTL;
  return {
    x: (rtl ? scroller.right - scrollDOM.clientWidth * scaleX : scroller.left) - scrollDOM.scrollLeft * scaleX,
    y: scroller.top - scrollDOM.scrollTop * scaleY,
  };
}

function selectionMarkers(view: EditorView): LayerMarker[] {
  const selections = view.state.selection.ranges.filter(range => !range.empty);
  if (!selections.length) return [];
  const { scaleX, scaleY, state } = view;
  const rtl = view.textDirection === Direction.RTL;
  const { x, y } = layerOrigin(view);
  const range = view.dom.ownerDocument.createRange();
  const markers: LayerMarker[] = [];
  for (const selection of selections) {
    const groups: Box[][] = [];
    let rows: Box[] = [];
    function add(box: Box, horizontalPad = 2 * scaleX) {
      const next = { left: box.left - x - horizontalPad, right: box.right - x + horizontalPad,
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
        let boxes: Box[] = [];
        const start = view.domAtPos(pos, 1);
        if (end > pos) {
          const finish = view.domAtPos(end, -1);
          range.setStart(start.node, start.offset);
          range.setEnd(finish.node, finish.offset);
          boxes = mergeRowBoxes(range.getClientRects());
        }
        let newlineOnly = false;
        if (to > line.to) {
          // Show the selected newline as a short tail on the last wrapped row.
          const at = view.coordsAtPos(line.to, -1);
          if (at) {
            const width = 4 * scaleX;
            const edge = rtl ? 'left' : 'right';
            const finalBox = boxes.find(box => Math.abs(box[edge] - at.left) <= scaleX
              && box.top < at.bottom && box.bottom > at.top);
            if (finalBox) finalBox[edge] += rtl ? -width : width;
            else if (!boxes.length) {
              // Align with the padded text edge, but don't add that padding to
              // the width of a newline-only mark: it should match the tail.
              const left = at.left - (rtl ? width - 2 * scaleX : 2 * scaleX);
              newlineOnly = true;
              boxes.push({ left, right: left + width, top: at.top, bottom: at.bottom });
            } else boxes.push({ left: rtl ? at.left - width : at.left, right: rtl ? at.left : at.left + width,
              top: at.top, bottom: at.bottom });
          }
        }
        // A selection starting at the logical line's beginning includes its
        // visual indent. Keep mid-line starts exact, and extend only the
        // first wrap's leading box so bidi fragments stay separate.
        if (pos === line.from && boxes.length) {
          const element = start.node.nodeType === 1 ? start.node as Element : start.node.parentElement;
          const row = element?.closest('.cm-line');
          if (row?.matches('.wb-list-line, .wb-code-line')) {
            const first = boxes[0];
            const leading = boxes.filter(box => box.top < first.bottom && box.bottom > first.top)
              .reduce((a, b) => (rtl ? b.right > a.right : b.left < a.left) ? b : a);
            const rect = row.getBoundingClientRect();
            if (rtl) leading.right = Math.max(leading.right, rect.right + (newlineOnly ? 2 * scaleX : 0));
            else leading.left = Math.min(leading.left, rect.left - (newlineOnly ? 2 * scaleX : 0));
          }
        }
        for (const box of boxes) add(box, newlineOnly ? 0 : undefined);
        pos = line.to + 1;
      }
    }
    if (groups.length) markers.push(new SelectionShape(view.dom.ownerDocument,
      groups.map(rows => contour(rows, 3.5 * Math.min(scaleX, scaleY))).join(' ')));
  }
  return markers;
}

// Use the browser's inline fragments so soft-wrapped code has a separate
// backplate on each row, not one rectangle covering adjacent prose.
export const inlineCodeBackground = layer({
  above: false,
  class: 'wb-inline-code-layer',
  update: update => update.selectionSet || update.docChanged || update.viewportChanged,
  markers(view) {
    const spans = view.contentDOM.querySelectorAll('.wb-inline-code-mark');
    if (!spans.length) return [];
    const { x, y } = layerOrigin(view);
    const markers: RectangleMarker[] = [];
    for (const span of spans) {
      if (span.closest('.cm-content') !== view.contentDOM) continue;
      for (const rect of span.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) {
          markers.push(new RectangleMarker('wb-inline-code-backplate', rect.left - x, rect.top - y, rect.width, rect.height));
        }
      }
    }
    return markers;
  },
});

export const textSelection = layer({
  above: false,
  class: 'wb-selection-layer',
  markers: selectionMarkers,
  update: update => update.selectionSet || update.docChanged || update.viewportChanged,
});
