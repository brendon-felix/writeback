import { isolateHistory, redo, undo } from '@codemirror/commands';
import type { SyntaxNode } from '@lezer/common';
import { WidgetType, type EditorView } from '@codemirror/view';
import type { AppCommand } from './command-palette';
import { tableElement } from './preview-widgets';
import { cellMarkdown, formatTable, readTableClipboard, type MarkdownTable, type TableAlignment } from './table-model';
import type { WikiContext } from './wiki-links';

// Keep the Markdown document authoritative. The widget owns only focus and
// selection; every edit goes through CodeMirror's normal history and saves.
export class EditableTable extends WidgetType {
  constructor(readonly node: SyntaxNode, readonly source: string, readonly model: MarkdownTable,
    readonly references: ReadonlyMap<string, string>, readonly context?: WikiContext) { super(); }

  get from() { return this.node.from; }
  eq(other: EditableTable) {
    return this.from === other.from && this.source === other.source && this.context === other.context &&
      (this.references === other.references || !this.references.size && !other.references.size);
  }
  render(doc: Document) {
    return tableElement(doc, this.node, (from, to) => this.source.slice(from - this.from, to - this.from), this.references, this.context);
  }
  toDOM(view: EditorView) {
    const editor = new TableEditor(view, this);
    editors.set(editor.host, editor);
    return editor.host;
  }
  updateDOM(host: HTMLElement) {
    const editor = editors.get(host);
    if (!editor || (editor.widget.from !== this.from && editor.widget.source !== this.source)) return false;
    editor.update(this);
    return true;
  }
  ignoreEvent(event: Event) {
    return !(event.target instanceof Element && event.target.closest('[data-note], [data-web-link]'));
  }
}
const editors = new WeakMap<HTMLElement, TableEditor>();

/** Offer table commands only for the editable widget that owned focus. */
export function tablePaletteCommands(trigger: Element | null, view: EditorView): AppCommand[] {
  const host = trigger?.closest<HTMLElement>('.wb-table-editor');
  const editor = host && editors.get(host);
  return editor?.view === view && trigger ? editor.paletteCommands(trigger) : [];
}

type Cell = { row: number; column: number };
type Axis = 'row' | 'column';
type Operation = 'before' | 'after' | 'delete' | 'copy' | -1 | 1;
const cellRange = (anchor: Cell, head: Cell) => ({
  top: Math.min(anchor.row, head.row), bottom: Math.max(anchor.row, head.row),
  left: Math.min(anchor.column, head.column), right: Math.max(anchor.column, head.column),
});
const same = (a: Cell, b: Cell) => a.row === b.row && a.column === b.column;
const clamp = (n: number, length: number) => Math.min(Math.max(n, 0), length - 1);

class TableEditor {
  readonly doc: Document;
  readonly host: HTMLDivElement;
  readonly scroll: HTMLDivElement;
  readonly actions: HTMLDivElement;
  table!: HTMLTableElement;
  rowHandles: HTMLButtonElement[] = [];
  columnHandles: HTMLButtonElement[] = [];
  anchor: Cell = { row: 0, column: 0 };
  head = this.anchor;
  selection: 'cells' | 'rows' | 'columns' = 'cells';
  input?: HTMLTextAreaElement;
  editing?: Cell;
  writing = false;
  drag?: { start: Cell; extended: boolean };
  moving?: { axis: 'row' | 'column'; index: number };

  constructor(readonly view: EditorView, public widget: EditableTable) {
    this.doc = view.dom.ownerDocument;
    this.host = this.doc.createElement('div');
    this.host.className = 'wb-rendered-table wb-table-editor';
    this.scroll = this.doc.createElement('div');
    this.scroll.className = 'wb-table-scroll';
    this.actions = this.doc.createElement('div');
    this.actions.className = 'wb-table-actions';
    this.host.append(this.scroll, this.actions);
    this.build();
    this.buildActions();
    this.host.addEventListener('keydown', this.keydown);
    this.host.addEventListener('copy', event => this.copy(event));
    this.host.addEventListener('cut', event => this.copy(event, true));
    this.host.addEventListener('paste', this.paste);
    this.host.addEventListener('pointerdown', event => {
      const at = this.hit(event);
      if (at && event.button === 0 && !event.shiftKey && !this.interactive(event)) this.drag = { start: at, extended: false };
    });
    this.host.addEventListener('pointermove', event => {
      const at = this.hit(event);
      if (!event.buttons) this.drag = undefined;
      if (!this.drag || !at || same(at, this.drag.start) && !this.drag.extended) return;
      this.drag.extended = true;
      this.finish();
      this.select(this.drag.start, at);
    });
    this.host.addEventListener('click', event => {
      const dragged = this.drag?.extended;
      this.drag = undefined;
      const at = this.hit(event);
      if (!at || this.interactive(event) || dragged) return;
      if (event.shiftKey) { this.finish(); this.select(this.anchor, at); }
      else this.edit(at);
    });
    this.host.addEventListener('dragover', event => {
      const at = this.hit(event);
      if (!at || !this.moving || (this.moving.axis === 'row' && at.row === 0)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    });
    this.host.addEventListener('drop', event => {
      const at = this.hit(event);
      const moving = this.moving;
      if (!at || !moving) return;
      event.preventDefault();
      event.stopPropagation();
      this.moving = undefined;
      this.move(moving.axis, moving.index, moving.index, at[moving.axis]);
    });
    this.host.addEventListener('contextmenu', event => {
      const at = this.hit(event);
      const inInput = event.target === this.input;
      if (!at || (inInput ? this.input!.selectionStart !== this.input!.selectionEnd : this.interactive(event))) return;
      event.preventDefault();
      this.finish();
      const { top, bottom, left, right } = this.range;
      if (at.row < top || at.row > bottom || at.column < left || at.column > right) this.select(at, at);
      const menu = this.actions.querySelector('details')!;
      const rect = this.host.getBoundingClientRect();
      const scroller = this.view.scrollDOM.getBoundingClientRect();
      menu.style.setProperty('--table-menu-left', `${Math.max(0, Math.min(event.clientX - rect.left, scroller.right - rect.left - 180))}px`);
      const below = scroller.bottom - event.clientY;
      const above = event.clientY - scroller.top;
      menu.style.setProperty('--table-menu-height', `${Math.max(60, Math.max(above, below) - 8)}px`);
      menu.style.setProperty('--table-menu-top', `${event.clientY - rect.top}px`);
      menu.classList.toggle('wb-table-menu-above', above > below);
      menu.classList.add('wb-table-context');
      menu.open = true;
      menu.querySelector('button')?.focus({ preventScroll: true });
    });
  }

  private get model() { return this.widget.model; }
  private button(label: string, text: string, action: (event: MouseEvent) => void) {
    const button = this.doc.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.textContent = text;
    button.addEventListener('click', action);
    return button;
  }
  private handle(axis: 'row' | 'column', index: number) {
    const handle = this.button(`Select ${axis} ${index + 1}`, axis === 'row' ? '⋮' : '⠿', event => {
      this.finish();
      const type = axis === 'row' ? 'rows' : 'columns';
      const first = event.shiftKey && this.selection === type ? this.anchor[axis] : index;
      const { rows, alignments } = this.model;
      if (axis === 'row') this.select({ row: first, column: 0 }, { row: index, column: alignments.length - 1 }, type);
      else this.select({ row: 0, column: first }, { row: rows.length - 1, column: index }, type);
    });
    handle.className = `wb-table-${axis}-handle`;
    handle.draggable = axis === 'column' || index > 0;
    handle.addEventListener('dragstart', event => {
      if (!event.dataTransfer) return;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-writeback-table-axis', axis);
      this.moving = { axis, index };
    });
    handle.addEventListener('dragend', () => { this.moving = undefined; });
    return handle;
  }
  private build(table = this.widget.render(this.doc)) {
    this.table = table;
    table.setAttribute('role', 'grid');
    table.setAttribute('aria-label', 'Markdown table');
    table.setAttribute('aria-multiselectable', 'true');
    this.rowHandles = [];
    this.columnHandles = [];
    Array.from(table.rows).forEach((row, r) => Array.from(row.cells).forEach((cell, c) => {
      if (r) cell.setAttribute('role', 'gridcell');
      const content = this.doc.createElement('div');
      content.className = 'wb-table-cell-content';
      content.append(...cell.childNodes);
      cell.append(content);
      if (c === 0) {
        const handle = this.handle('row', r);
        this.rowHandles.push(handle);
        cell.append(handle);
      }
      if (r === 0) {
        const handle = this.handle('column', c);
        this.columnHandles.push(handle);
        cell.append(handle);
      }
    }));
    this.scroll.replaceChildren(table);
    this.paint();
  }
  update(widget: EditableTable) {
    const old = this.model;
    this.widget = widget;
    if (old.rows.length !== this.model.rows.length || old.alignments.length !== this.model.alignments.length) {
      this.finish();
      this.anchor = this.bound(this.anchor);
      this.head = this.bound(this.head);
      this.build();
    } else {
      const updated = widget.render(this.doc);
      Array.from(updated.rows).forEach((row, r) => Array.from(row.cells).forEach((cell, c) => {
        const current = this.table.rows[r].cells[c];
        current.style.textAlign = cell.style.textAlign;
        current.firstElementChild!.replaceChildren(...cell.childNodes);
      }));
      if (this.input && this.editing && !this.writing) {
        const value = this.model.rows[this.editing.row][this.editing.column];
        if (cellMarkdown(this.input.value) !== value) this.input.value = value;
      }
      this.paint();
    }
  }
  private bound(at: Cell): Cell {
    return { row: clamp(at.row, this.model.rows.length), column: clamp(at.column, this.model.alignments.length) };
  }
  private cell(at: Cell) { return this.table.rows[at.row].cells[at.column]; }
  private hit(event: Event) { return this.cellAt(event.target as Element); }
  private cellAt(target: Element): Cell | undefined {
    const cell = target.closest<HTMLTableCellElement>('td, th');
    if (!cell || cell.closest('table') !== this.table) return;
    return { row: (cell.parentElement as HTMLTableRowElement).rowIndex, column: cell.cellIndex };
  }
  private interactive(event: Event) {
    return (event.target as Element).closest('textarea, button, a, [data-note], [data-web-link], [data-tag]');
  }
  private get range() { return cellRange(this.anchor, this.head); }

  paletteCommands(trigger: Element): AppCommand[] {
    const { from, source } = this.widget;
    const current = () => this.host.isConnected && this.view.contentDOM.contains(this.host) && !this.view.state.readOnly &&
      this.widget.from === from && this.widget.source === source &&
      this.view.state.doc.sliceString(from, from + source.length) === source;
    if (!current()) return [];

    // Opening the palette can blur a cell input or close the table's own menu.
    // Capture the intended selection now without touching focus or the document.
    let { anchor, head, selection } = this;
    const at = this.cellAt(trigger);
    const { top, bottom, left, right } = this.range;
    if (at && (at.row < top || at.row > bottom || at.column < left || at.column > right)) {
      anchor = head = at;
      selection = 'cells';
    }
    const range = cellRange(anchor, head);
    const command = (suffix: string, label: string, run: () => void): AppCommand => ({
      id: `editor:table-${suffix}`, label: `Table: ${label}`, run: () => {
        if (!current()) return;
        this.saveCell();
        this.finish();
        this.select(anchor, head, selection);
        run();
      },
    });
    const commands: AppCommand[] = [];
    for (const axis of ['row', 'column'] as const) {
      const row = axis === 'row';
      const id = row ? 'row' : 'col';
      const previous = row ? 'up' : 'left';
      const next = row ? 'down' : 'right';
      const add = (operation: Operation, suffix: string, label: string) => {
        if (this.canChange(axis, operation, range)) commands.push(command(`${id}-${suffix}`, label, () => this.change(axis, operation)));
      };
      add('before', 'before', row ? 'Add row above' : 'Add column to the left');
      add('after', 'after', row ? 'Add row below' : 'Add column to the right');
      add('delete', 'delete', `Delete ${axis}`);
      add('copy', 'copy', `Duplicate ${axis}`);
      add(-1, previous, `Move ${axis} ${previous}`);
      add(1, next, `Move ${axis} ${next}`);
    }
    for (const alignment of ['left', 'center', 'right'] as const) {
      commands.push(command(`col-align-${alignment}`, `Align ${alignment}`, () => this.align(alignment)));
    }
    return commands;
  }
  private paint() {
    const { top, bottom, left, right } = this.range;
    const multiple = top !== bottom || left !== right;
    this.host.classList.toggle('wb-table-range', multiple);
    for (const row of this.table.rows) for (const cell of row.cells) {
      const r = row.rowIndex, c = cell.cellIndex;
      const selected = r >= top && r <= bottom && c >= left && c <= right;
      cell.tabIndex = r === this.head.row && c === this.head.column && !this.input ? 0 : -1;
      cell.setAttribute('aria-selected', String(selected));
      const edges = multiple && selected ? [r === top && 'top', r === bottom && 'bottom', c === left && 'left', c === right && 'right'].filter(Boolean).join(' ') : '';
      if (edges) cell.dataset.selectionEdge = edges;
      else delete cell.dataset.selectionEdge;
    }
    this.rowHandles.forEach((handle, i) => handle.setAttribute('aria-pressed', String(this.selection === 'rows' && i >= top && i <= bottom)));
    this.columnHandles.forEach((handle, i) => handle.setAttribute('aria-pressed', String(this.selection === 'columns' && i >= left && i <= right)));
  }
  private select(anchor: Cell, head: Cell, selection: TableEditor['selection'] = 'cells') {
    this.anchor = this.bound(anchor);
    this.head = this.bound(head);
    this.selection = selection;
    this.paint();
    this.cell(this.head).focus();
  }
  private edit(at: Cell, initial?: string) {
    if (this.editing && same(at, this.editing)) return;
    this.finish();
    this.select(at, at);
    this.editing = at;
    const input = this.input = this.doc.createElement('textarea');
    input.setAttribute('aria-label', 'Edit cell');
    input.rows = 1;
    input.value = initial ?? this.model.rows[at.row][at.column];
    input.addEventListener('input', event => { if (!(event as InputEvent).isComposing) this.saveCell(); });
    input.addEventListener('compositionend', () => this.saveCell());
    input.addEventListener('blur', () => {
      if (this.input !== input) return;
      this.saveCell();
      this.finish();
    });
    this.cell(at).append(input);
    this.cell(at).classList.add('wb-table-cell-editing');
    input.focus();
    if (initial === undefined) input.select(); else { input.setSelectionRange(input.value.length, input.value.length); this.saveCell(); }
    this.paint();
  }
  private finish() {
    const input = this.input;
    if (!input) return;
    input.parentElement?.classList.remove('wb-table-cell-editing');
    this.input = this.editing = undefined;
    input.remove();
    this.paint();
  }
  private saveCell() {
    if (!this.input || !this.editing) return;
    const { row, column } = this.editing;
    const value = cellMarkdown(this.input.value);
    if (value === this.model.rows[row][column]) return;
    const next = this.clone();
    next.rows[row][column] = value;
    this.commit(next, 'input.type', true);
  }
  private clone() { return { rows: this.model.rows.map(row => [...row]), alignments: [...this.model.alignments] }; }
  private commit(model: MarkdownTable, userEvent = 'input.table', typing = false) {
    const { from, source } = this.widget;
    const state = this.view.state;
    const to = from + source.length;
    if (state.readOnly || state.doc.sliceString(from, to) !== source) return false;
    const text = formatTable(model);
    // Bound widget size before applying a change so the active table cannot
    // disappear into a fallback in the middle of typing or pasting.
    if (text.length > 64_000 || model.rows.length > 400 || model.alignments.length > 100) return false;
    if (text === source) return true;
    this.writing = typing;
    try {
      this.view.dispatch({ changes: { from, to, insert: text.split('\n').join(state.lineBreak) }, userEvent,
        annotations: typing ? undefined : isolateHistory.of('full') });
    } finally { this.writing = false; }
    return true;
  }
  private canChange(axis: Axis, operation: Operation, { top, bottom, left, right } = this.range) {
    const row = axis === 'row';
    const start = row ? top : left, end = row ? bottom : right;
    const length = row ? this.model.rows.length : this.model.alignments.length;
    const count = end - start + 1;
    if (typeof operation === 'number') return start >= (row ? 1 : 0) && start + operation >= (row ? 1 : 0) && end + operation < length;
    if (operation === 'delete') return count < length;
    return length + (operation === 'copy' ? count : 1) <= (row ? 400 : 100);
  }
  private change(axis: Axis, operation: Operation) {
    this.finish();
    if (!this.canChange(axis, operation)) { this.cell(this.head).focus(); return; }
    const { top, bottom, left, right } = this.range;
    const row = axis === 'row';
    const start = row ? top : left, end = row ? bottom : right;
    if (typeof operation === 'number') { this.move(axis, start, end, start + operation); return; }
    const next = this.clone();
    const at = operation === 'after' || operation === 'copy' ? end + 1 : operation === 'before' && row ? Math.max(1, start) : start;
    const modify = <T>(items: T[], blank: T, copy = (item: T) => item) => {
      if (operation === 'delete') items.splice(start, end - start + 1);
      else if (operation === 'copy') items.splice(at, 0, ...items.slice(start, end + 1).map(copy));
      else items.splice(at, 0, blank);
    };
    if (row) modify(next.rows, next.alignments.map(() => ''), cells => [...cells]);
    else { modify(next.alignments, ''); next.rows.forEach(cells => modify(cells, '')); }
    if (!this.commit(next)) return;
    const target = { row: row ? at : this.head.row, column: row ? this.head.column : at };
    this.select(target, target);
  }
  private move(axis: Axis, start: number, end: number, target: number) {
    const next = this.clone();
    const row = axis === 'row';
    const length = row ? next.rows.length : next.alignments.length;
    const min = row ? 1 : 0;
    if (start < min || target < min || target + end - start >= length || target === start) {
      this.cell(this.head).focus();
      return;
    }
    this.finish();
    const move = <T>(items: T[]) => items.splice(target, 0, ...items.splice(start, end - start + 1));
    if (row) move(next.rows);
    else { move(next.alignments); next.rows.forEach(move); }
    if (!this.commit(next)) return;
    if (row) this.select({ row: target, column: 0 }, { row: target + end - start, column: next.alignments.length - 1 }, 'rows');
    else this.select({ row: 0, column: target }, { row: next.rows.length - 1, column: target + end - start }, 'columns');
  }
  private append(axis: 'row' | 'column', edit = false) {
    const next = this.clone();
    const target = axis === 'row' ? { row: next.rows.length, column: 0 } : { row: 0, column: next.alignments.length };
    if (axis === 'row') next.rows.push(next.alignments.map(() => ''));
    else { next.alignments.push(''); next.rows.forEach(row => row.push('')); }
    if (!this.commit(next)) return;
    if (edit) this.edit(target); else this.select(target, target);
  }
  private buildActions() {
    this.actions.append(this.button('Add row', '+ Row', () => this.append('row')),
      this.button('Add column', '+ Column', () => this.append('column')));
    const menu = this.doc.createElement('details');
    const summary = this.doc.createElement('summary');
    summary.textContent = 'Table actions';
    const controls = this.doc.createElement('div');
    controls.className = 'wb-table-menu';
    const close = () => { menu.open = false; menu.classList.remove('wb-table-context'); };
    menu.addEventListener('focusout', event => {
      if (menu.classList.contains('wb-table-context') && !menu.contains(event.relatedTarget as Node | null)) close();
    });
    menu.addEventListener('keydown', event => {
      if (event.key === 'Escape' && menu.open) {
        event.preventDefault(); close(); this.cell(this.head).focus();
      }
    });
    const action = (label: string, run: () => void) => this.button(label, label, () => { close(); run(); });
    for (const axis of ['row', 'column'] as const) {
      controls.append(
        action(`Insert ${axis} ${axis === 'row' ? 'above' : 'left'}`, () => this.change(axis, 'before')),
        action(`Insert ${axis} ${axis === 'row' ? 'below' : 'right'}`, () => this.change(axis, 'after')),
        action(`Move ${axis} ${axis === 'row' ? 'up' : 'left'}`, () => this.change(axis, -1)),
        action(`Move ${axis} ${axis === 'row' ? 'down' : 'right'}`, () => this.change(axis, 1)),
        action(`Duplicate ${axis}`, () => this.change(axis, 'copy')),
        action(`Delete ${axis}`, () => this.change(axis, 'delete')),
      );
    }
    for (const alignment of ['left', 'center', 'right', ''] as const) {
      controls.append(action(alignment ? `Align ${alignment}` : 'Clear alignment', () => this.align(alignment)));
    }
    menu.append(summary, controls);
    this.actions.append(menu);
  }
  private align(alignment: TableAlignment) {
    const next = this.clone();
    for (let c = this.range.left; c <= this.range.right; c++) next.alignments[c] = alignment;
    if (this.commit(next)) this.cell(this.head).focus();
  }
  private clear() {
    const next = this.clone();
    const { top, bottom, left, right } = this.range;
    for (let r = top; r <= bottom; r++) for (let c = left; c <= right; c++) next.rows[r][c] = '';
    this.commit(next, 'delete.table');
  }
  private copy(event: ClipboardEvent, cut = false) {
    if (event.target === this.input || !event.clipboardData) return;
    const { top, bottom, left, right } = this.range;
    const plain = this.model.rows.slice(top, bottom + 1).map(row => row.slice(left, right + 1).join('\t')).join('\n');
    event.clipboardData.setData('text/plain', plain);
    event.preventDefault();
    if (cut) this.clear();
  }
  private paste = (event: ClipboardEvent) => {
    const data = event.clipboardData;
    if (!data?.types.includes('text/plain')) return;
    const text = data.getData('text/plain');
    if (event.target === this.input && !/[\t\r\n]/.test(text)) return;
    event.preventDefault();
    if (text.length > 64_000) return;
    const matrix = readTableClipboard(text);
    const { top, left } = this.range;
    const next = this.clone();
    const columns = matrix.reduce((max, row) => Math.max(max, row.length), 0);
    if (top + matrix.length > 400 || left + columns > 100) return;
    while (next.alignments.length < left + columns) {
      next.alignments.push(''); next.rows.forEach(row => row.push(''));
    }
    while (next.rows.length < top + matrix.length) next.rows.push(next.alignments.map(() => ''));
    matrix.forEach((row, r) => row.forEach((value, c) => { next.rows[top + r][left + c] = cellMarkdown(value); }));
    this.finish();
    if (this.commit(next, 'input.paste')) this.select({ row: top, column: left }, { row: top + matrix.length - 1, column: left + columns - 1 });
  };
  private keydown = (event: KeyboardEvent) => {
    const at = this.hit(event);
    if (!at || event.isComposing || (this.interactive(event) && event.target !== this.input)) return;
    const { key, shiftKey } = event;
    const editing = event.target === this.input;
    const mod = event.metaKey || event.ctrlKey;
    const cancel = () => { event.preventDefault(); event.stopPropagation(); };
    if (mod && key.toLowerCase() === 'z') {
      cancel();
      (shiftKey ? redo : undo)(this.view);
      if (this.host.isConnected && !this.input) this.cell(this.head).focus();
      return;
    }
    if (mod || event.altKey) return;
    if (key === 'Escape') {
      cancel();
      if (editing) { this.finish(); this.select(at, at); }
      else {
        const { from, source } = this.widget;
        const end = from + source.length;
        const anchor = end < this.view.state.doc.length ? end + 1 : Math.max(0, from - 1);
        this.view.dispatch({ selection: { anchor }, userEvent: 'select' });
        this.view.focus();
      }
    } else if (key === 'Tab' || editing && key === 'Enter' && !shiftKey) {
      const width = this.model.alignments.length;
      const next = key === 'Tab' ? at.row * width + at.column + (shiftKey ? -1 : 1) : (at.row + 1) * width + at.column;
      this.finish();
      if (next < 0) return;
      cancel();
      if (next >= this.model.rows.length * width) {
        this.append('row');
        this.edit({ row: this.model.rows.length - 1, column: key === 'Enter' ? at.column : 0 });
      } else this.edit({ row: Math.floor(next / width), column: next % width });
    } else if (!editing && (key === 'Enter' || key === 'F2')) {
      cancel(); this.edit(at);
    } else if (!editing && (key === 'Delete' || key === 'Backspace')) {
      cancel(); this.clear();
    } else if (!editing && /^Arrow(Left|Right|Up|Down)$/.test(key)) {
      cancel();
      const target = { row: at.row + (key === 'ArrowDown' ? 1 : key === 'ArrowUp' ? -1 : 0),
        column: at.column + (key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : 0) };
      this.select(shiftKey ? this.anchor : target, target);
    } else if (!editing && key.length === 1) {
      cancel(); this.edit(at, key);
    }
  };
}
