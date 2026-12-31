// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { writeBoard, type BoardItem } from './board';
import { copiedBoard, copyBoard } from './board-clipboard';

const session = { root: '/v', location: 'A/Board.board.svg', encode: (items: readonly BoardItem[] = []) => writeBoard(items) };
const text = (id: string, text: string): BoardItem => ({ id, type: 'text', color: 'red', size: 20, x: 5, y: 6, text });
const shape: BoardItem = { id: 's', type: 'shape', kind: 'ellipse', color: 'ink', size: 4, filled: true, x: 0, y: 0, width: 9, height: 9 };

it('carries items for boards and their text for anything else', () => {
  const items = [text('a', 'One & <two>'), shape, text('b', '**Three**')];
  const copy = copyBoard(session, items);
  expect(copy.text).toBe('One & <two>\n\n**Three**');
  expect(copiedBoard('something else', copy.data)).toMatchObject({ root: '/v', path: 'A/Board.board.svg', cut: false, items });
});

it('finds items copied from a menu only while their text is on the clipboard', () => {
  copyBoard(session, [text('a', 'One\nTwo')], true);
  expect(copiedBoard('One\r\nTwo')).toMatchObject({ cut: true, items: [{ id: 'a' }] });
  expect(copiedBoard('Other')).toBeUndefined();
  copyBoard(session, [shape]);
  expect(copiedBoard('Whiteboard item')?.items).toEqual([shape]);
  expect(copiedBoard('')).toBeUndefined();
});

it('ignores data that is not a board', () => {
  for (const data of ['nope', '{}', 'null', JSON.stringify({ id: 'a', root: '', path: '', board: '<svg/>' })]) expect(copiedBoard('', data)).toBeUndefined();
});
