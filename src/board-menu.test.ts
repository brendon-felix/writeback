import { expect, it, vi } from 'vitest';
import type { BoardItem, BoardLine, BoardShape } from './board';
import { selectionMenu } from './board-menu';

const line = (id: string, more: Partial<BoardLine> = {}): BoardLine => ({ id, type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 0, y: 0 }, { x: 9, y: 9 }], tail: false, head: true, ...more });
const shape = (id: string, more: Partial<BoardShape> = {}): BoardShape => ({ id, type: 'shape', kind: 'ellipse', color: 'ink', size: 4, filled: false, x: 0, y: 0, width: 9, height: 9, ...more });

function open(items: BoardItem[]) {
  const actions = { change: vi.fn((edit: (item: BoardItem) => BoardItem) => { items = items.map(edit); }), only: vi.fn(), cut: vi.fn(), copy: vi.fn(), duplicate: vi.fn(), order: vi.fn(), remove: vi.fn() };
  const menu = selectionMenu(items, actions);
  return { actions, menu, labels: menu.map(item => item?.label), choose: (label: string) => { menu.find(item => item?.label === label)!.run(); return items; } };
}

it('changes every line in a group, turning a mixed end on first', () => {
  const lines = [line('a'), line('b', { head: false, route: 'curve' })];
  expect(open(lines).choose('Add arrow at end')).toMatchObject([{ head: true }, { head: true }]);
  expect(open([line('a')]).choose('Remove arrow at end')).toMatchObject([{ head: false, tail: false }]);
  expect(open(lines).choose('Make elbow')).toMatchObject([{ route: 'elbow' }, { route: 'elbow' }]);
  expect(open(lines).labels).toContain('Delete 2 lines');
});

it('offers only what applies', () => {
  const plain = open([line('a', { head: false })]).labels;
  for (const label of ['Reverse arrow', 'Detach ends', 'Make straight', 'Fill']) expect(plain).not.toContain(label);
  const [detached] = open([line('a', { to: { id: 'b', side: 'top', at: .5 } })]).choose('Detach ends');
  expect(detached).not.toHaveProperty('to');
  expect(open([shape('a')]).labels).not.toContain('Change to ellipse');
  expect(open([shape('a'), shape('b', { filled: true })]).choose('Fill')).toMatchObject([{ filled: true }, { filled: true }]);
});

it('makes ink dotted, dashed or solid, but not text', () => {
  const mixed = [line('a', { pattern: 'dotted' }), shape('b')];
  const dotted = open(mixed).choose('Make dotted');
  expect(dotted).toMatchObject([{ pattern: 'dotted' }, { pattern: 'dotted' }]);
  expect(open(dotted).labels).not.toContain('Make dotted');
  expect(open(dotted).choose('Make dashed')).toMatchObject([{ pattern: 'dashed' }, { pattern: 'dashed' }]);
  const solid = open(dotted).choose('Make solid');
  for (const item of solid) expect(item).not.toHaveProperty('pattern');
  const words: BoardItem = { id: 't', type: 'text', color: 'ink', size: 20, x: 0, y: 0, text: 'Hi' };
  for (const items of [[words], [...mixed, words]]) for (const label of ['Make dotted', 'Make dashed', 'Make solid']) expect(open(items).labels).not.toContain(label);
});

it('narrows a mixed selection by kind, within the native menu limit', () => {
  const { labels, actions, choose } = open([line('a'), line('b'), shape('c')]);
  expect(labels.slice(0, 2)).toEqual(['Select only 2 lines', 'Select only 1 shape']);
  expect(labels).toContain('Delete 3 items');
  choose('Select only 2 lines');
  expect(actions.only).toHaveBeenCalledWith('line');
  const all = open([line('a', { to: { id: 'c', side: 'top', at: .5 } }), line('b', { route: 'curve' })]).labels;
  expect(all.length).toBeLessThanOrEqual(24);
});
