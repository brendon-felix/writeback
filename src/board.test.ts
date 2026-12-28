// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { namedAttachment } from './attachment-names';
import { boardBounds, darkBoard, isBlank, moveItem, readBoard, readPreviews, strokeInside, strokeTouches, textBounds, textOffset, writeBoard, type BoardItem, type BoardStroke, type BoardText } from './board';
import { changeLinks, embedTarget, readText } from './board-text';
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
  it('keeps colours, and leaves unknown ones uneditable', () => {
    const items = [{ ...stroke(), color: 'red' }, { ...text('Hi'), color: 'blue' }] as BoardItem[];
    const file = writeBoard(items);
    expect(readBoard(file)).toEqual(items);
    const svg = sanitizedSvg(file.buffer as ArrayBuffer);
    expect(svg).toMatch(/<path [^>]*fill="#c0392f"/);
    expect(svg).toMatch(/<text [^>]*fill="#2563b0"/);
    for (const name of ['pink', 'toString']) expect(readBoard(new TextEncoder().encode(source(file).replace('"color":"red"', `"color":"${name}"`)))).toBeUndefined();
  });
  it('has a dark picture that leaves the text itself alone', () => {
    const file = writeBoard([{ ...stroke(), color: 'red' } as BoardItem, text('fill="#fffdfb" ==h==')]);
    const svg = darkBoard(sanitizedSvg(file.buffer as ArrayBuffer));
    for (const color of ['#171719', '#dedcda', '#f08a7e', '#6b5523']) expect(svg).toContain(`fill="${color}"`);
    expect(svg).not.toContain('#c0392f');
    expect(new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('text')?.textContent).toContain('#fffdfb');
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
  it('keeps unmatched syntax and unfinished links as written', () => {
    expect(picture('2 * 3 # [a](')).toContain('>2 * 3 # [a](<');
  });
  it('reads links, tags, tasks and highlight colours', () => {
    const [line] = readText('**[Site](https://example.test/a)** [[Plan#Goal|the plan]] [Rel](A%20b.md) #work/now https://example.test/b ==🔴red==');
    expect(line.runs.filter(run => run.link).map(run => [run.text, run.link, !!run.style.bold])).toEqual([
      ['Site', { web: 'https://example.test/a' }, true],
      ['the plan', { note: 'Plan', heading: 'Goal' }, false],
      ['Rel', { note: 'A b.md', heading: undefined, relative: true }, false],
      ['#work/now', { tag: 'work/now' }, false],
      ['https://example.test/b', { web: 'https://example.test/b' }, false],
    ]);
    expect(line.runs.map(run => run.text).join('')).toBe(line.runs.length ? '**[Site](https://example.test/a)** [[Plan#Goal|the plan]] [Rel](A%20b.md) #work/now https://example.test/b ==🔴red==' : '');
    expect(line.runs.find(run => run.text === 'red')?.style.highlight).toBe('red');
    expect(readText('x\n- [ ] do')[1].runs.find(run => run.task)?.task).toEqual({ status: ' ', at: 4 });
    const svg = picture('==🔴red== [[Plan]]');
    expect(svg).toContain('fill="#f66c6c" fill-opacity=".4"');
    expect(svg).toContain('text-decoration="underline">Plan<');
  });
  it('hands whole blocks to the note renderer and keeps every line in place', () => {
    const blocks = ['```js\nlet a\n\nb\n```', '$$\nx^2\n$$', '| a | b |\n|---|---|\n| 1 | 2 |', '> [!tip] Hi\n> there', '```mermaid\ngraph TD\nA-->B\n```', 'Euler: $e^x$', '- [/] half\n- two'];
    const source = blocks.map((block, i) => `line ${i}\n\n${block}\n`).join('\n');
    const lines = readText(source);
    expect(lines.filter(line => line.rich).map(line => line.embed)).toEqual(blocks);
    expect(lines.filter(line => line.object).map(line => line.embed)).toEqual([blocks[1], blocks[4]]);
    expect(lines.map(line => source.slice(line.from, line.to)).join('\n')).toBe(source);
    expect(readText('costs $5 or 5 > 4 | 3').some(line => line.rich)).toBe(false);
    expect(picture(blocks[0])).toContain('>let a<');
  });
  it('rewrites link targets and leaves labels, headings and code alone', () => {
    const change = (target: string) => target === 'Old' || target === 'Old.md' ? 'New (1)' : undefined;
    expect(changeLinks('[[Old#H|Old]] ![[Old]] [Old](Old.md#H) [x](<Old.md>) `[[Old]]` [[Older]]', change))
      .toBe('[[New (1)#H|Old]] ![[New (1)]] [Old](New%20%281%29#H) [x](<New%20%281%29>) `[[Old]]` [[Older]]');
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

describe('embeds', () => {
  it('reads wiki and Markdown embeds that have a line to themselves', () => {
    expect(embedTarget('![[Files/A b.png#invert|300x200]]')).toEqual({ target: 'Files/A b.png', part: 'invert', label: '300x200', wiki: true, remote: false });
    expect(embedTarget('![Plan|300](Files/A%20b.pdf#page=2 "Title")')).toEqual({ target: 'Files/A b.pdf', part: 'page=2', label: 'Plan|300', wiki: false, remote: false });
    expect(embedTarget('![](<My file (1).png>)')?.target).toBe('My file (1).png');
    expect(embedTarget('![](https://example.test/a.png)')?.remote).toBe(true);
    expect(readText('![[A]]\n  ![x](b.png) \nsee ![[A]]\n[[A]]\n![[A').map(line => line.embed)).toEqual(['![[A]]', '![x](b.png)', undefined, undefined, undefined]);
  });
  it('saves each preview once, shows it as a picture and reads it back', () => {
    const image = '<image x="0" y="0" width="300" height="200" href="data:image/jpeg;base64,AAAA"/>';
    const previews = new Map([['![[A.png]]', { width: 300, height: 200, svg: image }]]);
    const items = [text('Top\n![[A.png]]\n![[A.png]]\nlast'), text('![[Unknown]]', 'u')];
    const file = writeBoard(items, undefined, previews);
    expect(readBoard(file)).toEqual(items);
    expect(source(file).match(/<image/g)).toHaveLength(1);
    expect(source(file)).toContain('>![[Unknown]]<');
    expect(readPreviews(file).get('![[A.png]]')).toMatchObject({ width: 300, height: 200 });
    expect(readPreviews(writeBoard(items, undefined, readPreviews(file))).size).toBe(1);
    expect(textBounds(items[0] as BoardText, undefined, previews).height).toBe(2 * 27 + 400);
    const svg = sanitizedSvg(file.buffer as ArrayBuffer);
    expect(svg).toContain('data:image/jpeg');
    expect(svg.match(/<use/g)).toHaveLength(2);
  });
  it('redraws previews saved by older versions once', async () => {
    const items = [text('![[A.png]]')], preview = { width: 30, height: 20, svg: '<rect/>' };
    const file = writeBoard(items, undefined, new Map([['![[A.png]]', preview]]));
    expect(readPreviews(file).get('![[A.png]]')?.stale).toBeUndefined();
    const old = readPreviews(new TextEncoder().encode(source(file).replace('"previews":2,', '')));
    expect(old.get('![[A.png]]')?.stale).toBe(true);
    const board = new BoardSession('/v', 'A.board.svg', 0, 'one', items, undefined, old);
    const save = vi.spyOn(desktop, 'saveEditable').mockResolvedValue('two');
    board.embedShown('![[A.png]]', preview);
    expect(board.dirty).toBe(true);
    await board.flush();
    board.embedShown('![[A.png]]', preview);
    expect(board.dirty).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
    await board.settle();
    vi.restoreAllMocks();
  });
  it('rejects pictures that are not raster data', () => {
    const svg = (href: string) => sanitizedSvg(new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg"><image href="${href}"/></svg>`).buffer);
    for (const href of ['https://example.test/a.png', 'data:image/svg+xml;base64,AAAA', 'data:text/html;base64,AAAA']) expect(svg(href)).not.toContain('<image');
  });
});

describe('selection', () => {
  const ink = stroke() as BoardStroke;
  it('finds ink along the line between points', () => {
    expect(strokeTouches(ink, { x: 25, y: 20 }, { x: 25, y: 20 }, 2)).toBe(true);
    expect(strokeTouches(ink, { x: 25, y: 40 }, { x: 25, y: 40 }, 2)).toBe(false);
    expect(strokeTouches(ink, { x: 25, y: 60 }, { x: 25, y: 0 }, 2)).toBe(true);
    expect(strokeInside(ink, { x: 20, y: 0, width: 5, height: 60 })).toBe(true);
    expect(strokeInside(ink, { x: 10, y: 40, width: 50, height: 10 })).toBe(false);
  });
  it('moves strokes and text', () => {
    expect((moveItem(ink, 5, -5)).points[0]).toEqual([15, 5, .5]);
    expect(moveItem(text('a'), 5, -5)).toMatchObject({ x: 10, y: 45 });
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
  it('keeps undo history, with new names, when only links change on disk', async () => {
    const board = new BoardSession('/v', 'A.board.svg', 0, 'one', [text('[[Old]]')]);
    board.add({ ...stroke(), points: [[1.234, 5.678, .5]] } as BoardItem);
    board.type(text('[[Old]] more') as never);
    board.stopTyping();
    vi.spyOn(desktop, 'saveEditable').mockResolvedValue('two');
    await board.flush();
    const read = vi.spyOn(desktop, 'readEditable');
    const onDisk = (items: BoardItem[], revision: string) => read.mockResolvedValue({ revision, bytes: writeBoard(items).buffer as ArrayBuffer });
    onDisk(board.items.map(item => item.type === 'text' ? { ...item, text: '[[New]] more' } : item), 'three');
    await board.refresh();
    expect(board.items[0]).toMatchObject({ text: '[[New]] more' });
    board.undo();
    expect(board.items[0]).toMatchObject({ text: '[[New]]' });
    board.redo();
    await board.flush();
    onDisk([text('Something else')], 'four');
    await board.refresh();
    expect(board.canUndo).toBe(false);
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
