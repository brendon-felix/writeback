// @vitest-environment jsdom
import { redo, undo } from '@codemirror/commands';
import { EditorView } from '@codemirror/view';
import { afterEach, expect, it, vi } from 'vitest';
import { newEditorState, previewMode, sourceDisplay } from './editor';
import { tablePaletteCommands } from './table-editor';
import { readTable } from './table-model';

const source = '| H1 | H2 | H3 |\n| --- | :---: | ---: |\n| A | B | C |\n| D | E | F |\n| G | H | I |';
const views: EditorView[] = [];
afterEach(() => views.splice(0).forEach(view => view.destroy()));

function open(doc = source, { readOnly = false, live = true } = {}) {
  const onUpdate = vi.fn();
  const view = new EditorView({ parent: document.body,
    state: newEditorState(doc, { anchor: 0, head: 0 }, live, false, { readOnly, onUpdate, follow() {} }) });
  views.push(view);
  return { view, onUpdate };
}
function table(view: EditorView, index = 0) {
  return view.dom.querySelectorAll<HTMLTableElement>('.wb-table-editor table')[index];
}
const text = (view: EditorView) => view.state.sliceDoc();
const get = (view: EditorView, trigger: Element, id: string) =>
  tablePaletteCommands(trigger, view).find(command => command.id === `editor:table-${id}`)!;

it('takes the triggering cell in the owning table, not a document cursor or another widget', () => {
  const { view, onUpdate } = open(`${source}\n\n${source}`);
  const { view: other } = open();
  const cell = table(view, 1).rows[2].cells[1];
  cell.focus(); // Programmatic focus does not change the widget's internal selection.
  expect(tablePaletteCommands(null, view)).toEqual([]);
  expect(tablePaletteCommands(view.contentDOM, view)).toEqual([]);
  expect(tablePaletteCommands(cell, other)).toEqual([]);
  get(view, cell.firstElementChild!, 'col-copy').run();
  const [first, second] = text(view).split('\n\n');
  expect(first).toBe(source);
  expect(readTable(second)).toEqual({
    rows: [['H1', 'H2', 'H2', 'H3'], ['A', 'B', 'B', 'C'], ['D', 'E', 'E', 'F'], ['G', 'H', 'H', 'I']],
    alignments: ['', 'center', 'center', 'right'],
  });
  expect(document.activeElement).toBe(table(view, 1).rows[2].cells[2]);
  expect(onUpdate.mock.calls.filter(([update]) => update.docChanged)).toHaveLength(1);
  expect(undo(view)).toBe(true);
  expect(text(view)).toBe(`${source}\n\n${source}`);
  expect(redo(view)).toBe(true);
  expect(text(view)).toBe(`${first}\n\n${second}`);
});

it('captures a selected range before palette focus changes', () => {
  const { view } = open();
  const grid = table(view);
  grid.rows[1].cells[0].querySelector<HTMLButtonElement>('.wb-table-row-handle')!.click();
  grid.rows[2].cells[0].querySelector<HTMLButtonElement>('.wb-table-row-handle')!
    .dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
  const copy = get(view, document.activeElement!, 'row-copy');
  // Changing the widget's current selection after capturing does not retarget the action.
  grid.rows[3].cells[0].querySelector<HTMLButtonElement>('.wb-table-row-handle')!.click();
  copy.run();
  expect(readTable(text(view))?.rows.map(row => row[0])).toEqual(['H1', 'A', 'D', 'A', 'D', 'G']);
});

it.each([
  ['row-before', ['H1', 'A', '', 'D', 'G']],
  ['row-after', ['H1', 'A', 'D', '', 'G']],
  ['row-delete', ['H1', 'A', 'G']],
  ['row-up', ['H1', 'D', 'A', 'G']],
  ['row-down', ['H1', 'A', 'G', 'D']],
] as const)('runs the row operation %s', (id, expected) => {
  const { view } = open();
  get(view, table(view).rows[2].cells[1], id).run();
  expect(readTable(text(view))?.rows.map(row => row[0])).toEqual(expected);
});

it.each([
  ['col-before', ['H1', '', 'H2', 'H3'], ['', '', 'center', 'right']],
  ['col-after', ['H1', 'H2', '', 'H3'], ['', 'center', '', 'right']],
  ['col-delete', ['H1', 'H3'], ['', 'right']],
  ['col-left', ['H2', 'H1', 'H3'], ['center', '', 'right']],
  ['col-right', ['H1', 'H3', 'H2'], ['', 'right', 'center']],
  ['col-align-left', ['H1', 'H2', 'H3'], ['', 'left', 'right']],
  ['col-align-center', ['H1', 'H2', 'H3'], ['', 'center', 'right']],
  ['col-align-right', ['H1', 'H2', 'H3'], ['', 'right', 'right']],
] as const)('runs the column operation %s', (id, header, alignments) => {
  const { view } = open();
  get(view, table(view).rows[2].cells[1], id).run();
  expect(readTable(text(view))?.rows[0]).toEqual(header);
  expect(readTable(text(view))?.alignments).toEqual(alignments);
});

it('captures commands from a cell input, preserving typed changes and separate undo steps', () => {
  const { view } = open();
  const cell = table(view).rows[2].cells[1];
  cell.click();
  const input = cell.querySelector('textarea')!;
  input.value = 'Edited';
  input.dispatchEvent(new Event('input'));
  const afterTyping = text(view);
  const duplicate = get(view, input, 'row-copy');
  view.focus(); // Blurs and removes the textarea, as when the palette takes focus.
  expect(input.isConnected).toBe(false);
  duplicate.run();
  expect(readTable(text(view))?.rows[3][1]).toBe('Edited');
  expect(document.activeElement).toBe(table(view).rows[3].cells[1]);
  expect(undo(view)).toBe(true);
  expect(text(view)).toBe(afterTyping);
  expect(undo(view)).toBe(true);
  expect(text(view)).toBe(source);
});

it('omits unsupported operations and rejects stale commands', () => {
  const { view } = open('| Only |\n| --- |');
  const trigger = table(view).rows[0].cells[0];
  const ids = tablePaletteCommands(trigger, view).map(command => command.id);
  for (const id of ['row-up', 'row-down', 'col-left', 'col-right', 'row-delete', 'col-delete']) {
    expect(ids).not.toContain(`editor:table-${id}`);
  }
  const add = get(view, trigger, 'row-after');
  view.dispatch({ effects: previewMode.reconfigure(sourceDisplay) });
  expect(tablePaletteCommands(trigger, view)).toEqual([]);
  add.run();
  expect(text(view)).toBe('| Only |\n| --- |');

  const { view: editable } = open();
  const body = table(editable).rows[1].cells[0];
  const captured = get(editable, body, 'row-after');
  const pos = source.indexOf('A');
  editable.dispatch({ changes: { from: pos, to: pos + 1, insert: 'New' } });
  captured.run();
  expect(text(editable)).toBe(source.replace('A', 'New'));
});

it('does not expose mutations for read-only rendering or Source mode', () => {
  const { view: readOnly } = open(source, { readOnly: true });
  const rendered = readOnly.dom.querySelector('table td')!;
  expect(rendered).not.toBeNull();
  expect(tablePaletteCommands(rendered, readOnly)).toEqual([]);
  const { view: raw } = open(source, { live: false });
  expect(tablePaletteCommands(raw.contentDOM.firstElementChild!, raw)).toEqual([]);
});
