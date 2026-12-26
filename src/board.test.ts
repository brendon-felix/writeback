// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { namedAttachment } from './attachment-names';
import { boardBounds, isBlank, readBoard, textOffset, writeBoard, type BoardItem, type BoardText } from './board';
import { BoardSession } from './board-session.svelte';
import { desktop } from './native';
import { sanitizedSvg } from './svg-preview';

const stroke = (id = 's'): BoardItem => ({ id, type: 'stroke', color: 'ink', size: 4, pressure: false, points: [[10, 10, .5], [40, 30, .5], [80, 20, .5]] });
const text = (value: string, id = 't'): BoardItem => ({ id, type: 'text', color: 'ink', size: 20, x: 5, y: 50, text: value });
const source = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('board files', () => {
  it('round-trips strokes, pen pressure and awkward text', () => {
    const pen: BoardItem = { id: 'p', type: 'stroke', color: 'ink', size: 4, pressure: true, points: [[1.5, 2, .25], [3, 4, .75]] };
    const items = [stroke(), pen, text('a < b & "c"\n  ]]> </metadata> 日本 🎉')];
    expect(readBoard(writeBoard(items))).toEqual(items);
  });
  it('is a picture that the SVG preview accepts', () => {
    const svg = sanitizedSvg(writeBoard([stroke(), text('Hello')]).buffer as ArrayBuffer);
    expect(svg).toContain('Hello');
    expect(svg).toContain('<path');
    expect(svg).not.toContain('metadata');
  });
  it('leaves out blank text and characters XML cannot hold', () => {
    expect(readBoard(writeBoard([text(' \n'), text('a\u0000\u000bb', 'u')]))).toHaveLength(1);
    expect(boardBounds([text('  ')])).toBeUndefined();
  });
  it('does not offer to edit files it does not fully understand', () => {
    const file = source(writeBoard([stroke()]));
    const read = (value: string) => readBoard(new TextEncoder().encode(value));
    expect(read(file)).toHaveLength(1);
    expect(read(file.replace(/<metadata.*<\/metadata>/, ''))).toBeUndefined();
    expect(read(file.replace('"version":1', '"version":2'))).toBeUndefined();
    expect(read(file.replace('"type":"stroke"', '"type":"arrow"'))).toBeUndefined();
    expect(read('not svg')).toBeUndefined();
  });
  it('keeps the whole suffix when renamed', () => {
    expect(namedAttachment('Plan', 'Untitled whiteboard.board.svg')).toEqual({ name: 'Plan.board.svg' });
    expect(namedAttachment('Plan.board.svg', 'Old.board.svg')).toEqual({ name: 'Plan.board.svg' });
  });
});

describe('Markdown text', () => {
  const picture = (value: string) => source(writeBoard([text(value)])).replace(/<metadata.*<\/metadata>/, '');
  it('sizes headings and styles inline text in the saved picture', () => {
    const svg = picture('# Big\n**b** *i* ~~s~~ `c` ==h== a\\*b\n- [x] done');
    expect(svg).toMatch(/font-size="40" font-weight="700">Big</);
    for (const part of ['font-weight="700">b<', 'font-style="italic">i<', 'line-through">s<', 'monospace">c<', '>h<', '☑ ', '>*<']) expect(svg).toContain(part);
    expect(svg).toContain('fill="#f3d98b"');
    expect(svg).not.toMatch(/\*\*|~~|==|# Big/);
  });
  it('keeps unmatched syntax and links as written', () => {
    expect(picture('2 * 3 # [a](b)')).toContain('>2 * 3 # [a](b)<');
  });
  it('treats text with nothing to show as blank', () => {
    expect([isBlank(text('# ')), isBlank(text('#')), isBlank(text('- '))]).toEqual([true, false, false]);
  });
  it('maps formatted positions back to the source', () => {
    const item = text('# Big\n**bold** end') as BoardText;
    const measure = (value: string, size: number) => value.length * size / 2;
    expect(textOffset(item, 5, 55, measure)).toBe(2);
    expect(textOffset(item, 5 + 20, 55, measure)).toBe(3);
    expect(textOffset(item, 5 + 20, 50 + 54 + 5, measure)).toBe(6 + 4);
    expect(textOffset(item, 900, 900, measure)).toBe(item.text.length);
  });
});

describe('board sessions', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  const bytes = new ArrayBuffer(0);

  it('creates one file, on the first real content', async () => {
    const create = vi.spyOn(desktop, 'importAttachment').mockResolvedValue('Board.board.svg');
    vi.spyOn(desktop, 'readEditable').mockRejectedValueOnce(Error('busy')).mockResolvedValue({ revision: 'one', bytes });
    const save = vi.spyOn(desktop, 'saveEditable').mockResolvedValue('two');
    const created = vi.fn();
    const board = new BoardSession('/v', '', 0, '', [], { folder: 'Notes', created });
    board.type(text(' ') as never);
    expect(await board.flush()).toBe(true);
    board.stopTyping();
    expect(board.items).toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
    board.add(stroke());
    expect(await board.flush()).toBe(false);
    expect(await board.flush()).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0][3]).toBe('Notes');
    expect(created).toHaveBeenCalledExactlyOnceWith('Board.board.svg');
    expect(save.mock.calls[0][2]).toBe('one');
    await board.settle();
  });
  it('undoes a stroke or a whole run of typing at a time', async () => {
    const board = new BoardSession('/v', '', 0, '', []);
    board.add(stroke());
    for (const value of ['H', 'Hi', 'Hi!']) board.type(text(value) as never);
    board.stopTyping();
    board.undo();
    expect(board.items.map(item => item.id)).toEqual(['s']);
    board.redo();
    expect(board.items[1]).toMatchObject({ text: 'Hi!' });
    board.undo(); board.undo();
    expect([board.items.length, board.canUndo, board.dirty]).toEqual([0, false, false]);
    await board.settle();
  });
  it('removes a text box emptied after it was finished, and undo restores it', async () => {
    const board = new BoardSession('/v', '', 0, '', []);
    board.type(text('Hi') as never);
    board.stopTyping();
    board.type(text('') as never);
    board.stopTyping();
    expect(board.items).toHaveLength(0);
    board.undo();
    expect(board.items).toMatchObject([{ text: 'Hi' }]);
    await board.settle();
  });
  it('takes outside changes only when there is nothing unsaved', async () => {
    const board = new BoardSession('/v', 'A.board.svg', 0, 'one', [stroke()]);
    vi.spyOn(desktop, 'readEditable').mockResolvedValue({ revision: 'two', bytes: writeBoard([stroke(), text('Outside')]).buffer as ArrayBuffer });
    board.add(stroke('mine'));
    await board.refresh();
    expect(board.items.map(item => item.id)).toEqual(['s', 'mine']);
    await board.refresh(true);
    expect(board.items.map(item => item.id)).toEqual(['s', 't']);
    expect(board.dirty).toBe(false);
    await board.settle();
  });
});
