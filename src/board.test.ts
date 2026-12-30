// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { namedAttachment } from './attachment-names';
import { boardBounds, copyItems, darkBoard, followAnchors, isBlank, itemFrame, itemInside, itemTouches, limitScale, lineHeight, lineRoutes, moveItem, moveItems, readBoard, readPreviews, resizeItem, resizeText, setPattern, shapeOutline, shapeMarks, shapeKinds, shapePath, strokeInside, strokePath, strokeTouches, textBounds, textOffset, writeBoard, type BoardItem, type BoardLine, type BoardShape, type BoardStroke, type BoardText, frameCorners, handleScales, itemBounds, resizeRotated, rotateItems, type BoardPoint } from './board';
import { headPath, linePath } from './board-lines';
import { changeLinks, embedKind, embedTarget, readText, sizeEmbed, textRows } from './board-text';
import { BoardSession } from './board-session.svelte';
import { desktop } from './native';
import { sanitizedSvg } from './svg-preview';

const stroke = (id = 's'): BoardItem => ({ id, type: 'stroke', color: 'ink', size: 4, pressure: false, points: [[10, 10, .5], [40, 30, .5], [80, 20, .5]] });
const text = (value: string, id = 't'): BoardItem => ({ id, type: 'text', color: 'ink', size: 20, x: 5, y: 50, text: value });
const shape = (id = 'a', more: Partial<BoardShape> = {}): BoardShape => ({ id, type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 0, y: 0, width: 100, height: 60, ...more });
const line = (more: Partial<BoardLine> = {}): BoardLine => ({ id: 'l', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 100, y: 30 }, { x: 200, y: 30 }], tail: false, head: true, ...more });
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
    expect(textBounds(items[0] as BoardText, undefined, previews).height).toBeCloseTo(2 * 20 * lineHeight + 400);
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

describe('shapes and lines', () => {
  const at = (x: number, y: number) => ({ x, y });
  const from = { id: 'a', side: 'right', at: .5 } as const, to = { id: 'b', side: 'left', at: .5 } as const;
  const pair = [shape('a'), shape('b', { x: 200 }), line({ from, to })];

  it('round-trips every kind and route', () => {
    const items = [...shapeKinds.map((kind, i) => shape(kind, { kind, filled: i % 2 === 0 })),
      ...lineRoutes.map(route => line({ id: route, route, tail: true, from: { id: 'rectangle', side: 'top', at: .1235 } })), line()];
    const read = readBoard(writeBoard(items))!;
    expect(read).toEqual(items);
    expect(read.at(-1)).not.toHaveProperty('from');
  });
  it('rounds what it saves', () => {
    const items = [shape('a', { x: 1.234, width: 9.876 }), line({ nodes: [at(.12, .16), at(9, 9)], from: { ...from, at: 1 / 3 } })];
    expect(readBoard(writeBoard(items))).toMatchObject([{ x: 1.2, width: 9.9 }, { nodes: [at(.1, .2), at(9, 9)], from: { at: .3333 } }]);
  });
  it('draws them in order, in a picture the preview accepts and can darken', () => {
    const file = writeBoard([shape('a', { filled: true }), stroke(), line({ color: 'red' }), shape('b')]);
    const svg = sanitizedSvg(file.buffer as ArrayBuffer);
    const paths = [...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('path')];
    expect(paths.map(path => path.getAttribute('stroke'))).toEqual(['#322b2c', null, '#c0392f', '#c0392f', '#322b2c']);
    expect(paths.map(path => path.getAttribute('fill'))).toEqual(['#322b2c', null, 'none', 'none', 'none']);
    expect(paths[0].getAttribute('fill-opacity')).toBe('0.14');
    expect(paths[2].getAttribute('stroke-linecap')).toBe('round');
    const dark = darkBoard(svg);
    for (const color of ['#dedcda', '#f08a7e']) expect(dark).toContain(`stroke="${color}"`);
    expect(dark).not.toMatch(/#322b2c|#c0392f/);
  });
  it('outlines each kind with a closed path', () => {
    expect(shapePath(shape())).toBe('M0 0L100 0L100 60L0 60Z');
    expect(shapePath(shape('a', { kind: 'triangle' }))).toBe('M50 0L100 60L0 60Z');
    expect(shapePath(shape('a', { kind: 'diamond' }))).toBe('M50 0L100 30L50 60L0 30Z');
    expect(shapePath(shape('a', { kind: 'ellipse' }))).toBe('M0 30A50 30 0 0 1 100 30A50 30 0 0 1 0 30Z');
    expect(shapePath(shape('a', { kind: 'rounded' }))).toMatch(/^M15 0H85A15 15 0 0 1 100 15V45.*Z$/);
  });
  it('rejects malformed items', () => {
    const bad: object[] = [{ kind: 'star' }, { filled: 1 }, { width: -1 }, { height: null }, { x: '0' }, { size: 0 }].map(more => ({ ...shape(), ...more }));
    bad.push(...[{ route: 'zigzag' }, { head: 'yes' }, { tail: null }, { size: -1 }, { nodes: [at(0, 0)] }, { nodes: [at(0, 0), null] }, { nodes: [at(0, 0), { x: 1 }] }, { from: null },
      { from: { ...from, id: 1 } }, { from: { ...from, side: 'middle' } }, { to: { ...to, at: 1.1 } }, { to: { ...to, at: -.1 } }].map(more => ({ ...line(), ...more })));
    const file = source(writeBoard([]));
    const read = (item: object) => readBoard(new TextEncoder().encode(file.replace('"items":[]', () => `"items":[${JSON.stringify(item)}]`)));
    for (const item of [shape(), line()]) expect(read({ ...item, extra: 1 })).toEqual([item]);
    for (const item of bad) expect(read(item), JSON.stringify(item)).toBeUndefined();
  });
  it('frames the geometry and bounds the ink, arrowheads included', () => {
    expect(itemFrame(shape())).toEqual({ x: 0, y: 0, width: 100, height: 60 });
    expect(itemFrame(stroke())).toEqual({ x: 10, y: 10, width: 70, height: 20 });
    expect(itemFrame(line())).toEqual({ x: 100, y: 30, width: 100, height: 0 });
    expect(itemFrame(text('Hi'))).toEqual(textBounds(text('Hi') as BoardText));
    expect(boardBounds([shape()])).toEqual({ x: -2, y: -2, width: 104, height: 64 });
    expect(boardBounds([line({ head: false })])).toEqual({ x: 98, y: 28, width: 104, height: 4 });
    const thick = line({ size: 24, tail: true }), box = boardBounds([thick])!;
    const barbs = headPath(thick).match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2);
    expect(box.y).toBeLessThanOrEqual(Math.min(...barbs) - 12);
    expect(box.y + box.height).toBeGreaterThanOrEqual(Math.max(...barbs) + 12);
  });
  it('finds each kind by its outline, and by its middle only when filled', () => {
    // The top left corner of the frame is ink only on a rectangle.
    for (const kind of shapeKinds) {
      const empty = shape('a', { kind }), full = shape('a', { kind, filled: true });
      const top = at(50, -3), middle = at(50, 30);
      expect(itemTouches(empty, top, top, 2), kind).toBe(true);
      expect(itemTouches(empty, top, top, .5), kind).toBe(false);
      expect(itemTouches(empty, middle, middle, 2), kind).toBe(false);
      expect(itemTouches(full, middle, middle, 2), kind).toBe(true);
      expect(itemTouches(empty, middle, at(50, 900), 1), kind).toBe(true);
      expect(itemTouches(empty, at(0, 0), at(0, 0), 1), kind).toBe(kind === 'rectangle');
      const inner = { x: 45, y: 28, width: 5, height: 5 };
      expect(itemInside(empty, inner), kind).toBe(false);
      expect(itemInside(full, inner), kind).toBe(true);
      expect(itemInside(empty, { x: 45, y: -5, width: 10, height: 10 }), kind).toBe(true);
      expect(itemInside(empty, { x: -5, y: -5, width: 200, height: 200 }), kind).toBe(true);
      expect(itemInside(full, { x: 200, y: 0, width: 10, height: 10 }), kind).toBe(false);
    }
  });
  it('finds lines and strokes, and leaves text to its element', () => {
    const box = { x: 0, y: 0, width: 300, height: 300 };
    expect(itemTouches(line(), at(150, 0), at(150, 90), 1)).toBe(true);
    expect(itemTouches(line(), at(150, 40), at(150, 40), 1)).toBe(false);
    expect(itemTouches(stroke(), at(25, 20), at(25, 20), 2)).toBe(true);
    expect(itemTouches(text('Hi'), at(6, 51), at(6, 51), 5)).toBe(false);
    expect([line(), stroke(), text('Hi')].map(item => itemInside(item, box))).toEqual([true, true, false]);
    expect(itemInside(line(), { x: 140, y: 40, width: 10, height: 10 })).toBe(false);
  });
  it('resizes geometry but not ink', () => {
    const old = { x: 0, y: 0, width: 100, height: 100 }, next = { x: 10, y: 20, width: 200, height: 50 };
    expect(resizeItem(shape(), old, next)).toEqual(shape('a', { x: 10, y: 20, width: 200, height: 30 }));
    expect(resizeItem(line(), old, next)).toEqual(line({ nodes: [at(210, 35), at(410, 35)] }));
    expect(resizeItem(stroke() as BoardStroke, old, next)).toMatchObject({ size: 4, points: [[30, 25, .5], [90, 35, .5], [170, 30, .5]] });
    expect(resizeItem(text('Hi'), old, next)).toMatchObject({ x: 20, y: 45, size: 10 });
    expect(resizeItem(text('Hi'), old, { ...old, width: 1, height: 1 }).size).toBe(8);
    expect(resizeItem(text('Hi'), old, { ...old, width: 9000, height: 9000 }).size).toBe(400);
    expect(resizeItem(line(), itemFrame(line()), { x: 0, y: 5, width: 50, height: 80 }).nodes).toEqual([at(0, 5), at(50, 5)]);
  });
  it('moves chosen items, with the lines that belong to them', () => {
    expect(moveItem(pair[2], 5, 5)).toEqual(line({ nodes: [at(105, 35), at(205, 35)], from, to }));
    const both = moveItems(pair, new Set(['a', 'b']), 5, 5);
    expect(both[2]).toEqual(moveItem(pair[2], 5, 5));
    const one = moveItems(pair, new Set(['a']), 5, 5);
    expect(one[0]).toMatchObject({ x: 5, y: 5 });
    expect(one[1]).toBe(pair[1]);
    expect(one[2]).toBe(pair[2]);
    const loose = moveItems(pair, new Set(['a', 'l']), 5, 5)[2];
    expect(loose).toEqual(line({ nodes: [at(105, 35), at(205, 35)], from }));
    expect(loose).not.toHaveProperty('to');
  });
  it('copies items, attached only to other copies', () => {
    const [a, b, joined] = copyItems(pair, new Set(['a', 'b', 'l']), 10, 0);
    expect(new Set([a.id, b.id, joined.id, 'a', 'b', 'l']).size).toBe(6);
    expect(joined).toEqual(line({ id: joined.id, nodes: [at(110, 30), at(210, 30)], from: { ...from, id: a.id }, to: { ...to, id: b.id } }));
    const copies = copyItems(pair, new Set(['b', 'l']), 10, 0);
    expect(copies).toHaveLength(2);
    expect(copies[1]).not.toHaveProperty('from');
    expect(copies[1]).toMatchObject({ to: { id: copies[0].id } });
    expect(pair[2]).toEqual(line({ from, to }));
  });
  it('keeps attached ends on their items', () => {
    expect(followAnchors(pair)).toBe(pair);
    const plain = [shape(), line()];
    expect(followAnchors(plain)).toBe(plain);
    const near = [pair[0], pair[1], line({ from, to, nodes: [at(100.04, 30), at(200, 30)] })];
    expect(followAnchors(near)).toBe(near);
    const moved = [pair[0], shape('b', { x: 300, y: 50 }), pair[2]], next = followAnchors(moved);
    expect(next[2]).toEqual(line({ nodes: [at(100, 30), at(300, 80)], from, to }));
    expect(next[0]).toBe(moved[0]);
    expect(next[1]).toBe(moved[1]);
    // Both ends may share one anchor object.
    expect(followAnchors([shape(), line({ from, to: from })])[1]).toMatchObject({ nodes: [at(100, 30), at(100, 30)] });
  });
  it('lets go of targets that are gone, blank or lines', () => {
    for (const target of [[], [text(' ', 'b')], [line({ id: 'b' })]]) {
      const next = followAnchors([shape(), ...target, pair[2]]).at(-1);
      expect(next).toEqual(line({ from }));
      expect(next).not.toHaveProperty('to');
    }
  });
});

describe('dashed ink', () => {
  const dashes = (path: string) => path.split('M').slice(1).map(dash => dash.split('L').map(point => point.split(' ').map(Number)));
  const lengthOf = (dash: number[][]) => dash.slice(1).reduce((sum, [x, y], i) => sum + Math.hypot(x - dash[i][0], y - dash[i][1]), 0);
  it('has whole dashes at open ends, and gaps wider than the ink', () => {
    for (const size of [1, 4, 24, 96]) for (const route of lineRoutes) {
      const all = dashes(linePath(line({ route, size, pattern: 'dashed', nodes: [{ x: 0, y: 0 }, { x: 1500, y: 900 }] })));
      expect([all[0][0], all.at(-1)!.at(-1)]).toEqual([[0, 0], [1500, 900]]);
      for (const end of [all[0], all.at(-1)!]) expect(lengthOf(end)).toBeGreaterThan(size * 1.8);
      for (let i = 1; i < all.length; i++) {
        const gap = Math.hypot(all[i][0][0] - all[i - 1].at(-1)![0], all[i][0][1] - all[i - 1].at(-1)![1]);
        if (gap) expect(gap).toBeGreaterThan(size * 1.5);
      }
    }
  });
  it('covers every corner of a shape, and stays whole when too short to break', () => {
    for (const kind of ['rectangle', 'diamond', 'triangle'] as const) {
      const box = shape('a', { kind, width: 400, height: 300, pattern: 'dashed' }), ends = dashes(shapeMarks(box)).flatMap(dash => [dash[0], dash.at(-1)!]);
      for (const { x, y } of shapeOutline(box)) expect(ends.filter(end => Math.hypot(end[0] - x, end[1] - y) < .1)).toHaveLength(2);
    }
    expect(dashes(linePath(line({ pattern: 'dashed', nodes: [{ x: 0, y: 0 }, { x: 9, y: 0 }] })))).toEqual([[[0, 0], [9, 0]]]);
    expect(linePath(line({ pattern: 'dashed', nodes: [{ x: 5, y: 5 }, { x: 5, y: 5 }] }))).toMatch(/^M5 5/);
  });
  it('never moves the dashes before the last two as a stroke grows, nor counts trembling', () => {
    const pen = (points: BoardPoint[]): BoardStroke => ({ id: 'p', type: 'stroke', color: 'ink', size: 4, pressure: true, pattern: 'dashed', points });
    const points = Array.from({ length: 200 }, (_, i): BoardPoint => [i * 2, Math.sin(i / 15) * 40, .5]);
    let before: string[] = [];
    for (let i = 1; i <= points.length; i++) {
      const now = strokePath(pen(points.slice(0, i))).split('M').slice(1);
      expect(now.slice(0, Math.max(0, before.length - 2))).toEqual(before.slice(0, -2));
      before = now;
    }
    expect(before.length).toBeGreaterThan(12);
    const still = Array.from({ length: 300 }, (_, i): BoardPoint => [10 + i % 2 * .3, 10, .5]);
    expect(strokePath(pen(still)).split('M')).toHaveLength(2);
  });
});

describe('dotted ink', () => {
  const pen = (points: [number, number, number][]): BoardStroke => ({ id: 'p', type: 'stroke', color: 'ink', size: 4, pressure: true, pattern: 'dotted', points });
  const places = (path: string) => [...path.matchAll(/M(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)]);
  /** The middle and radius of each disc. */
  const discs = (path: string) => [...path.matchAll(/M(-?[\d.]+) (-?[\d.]+)a([\d.]+)/g)].map(([, x, y, r]) => [Number(x) + Number(r), Number(y), Number(r)]);
  const gaps = (dots: number[][]) => dots.slice(1).map(([x, y], i) => Math.hypot(x - dots[i][0], y - dots[i][1]));

  it('round-trips, and is left out of solid items', () => {
    const solid = [stroke(), shape(), line()], dotted = solid.map(item => setPattern(item, 'dotted'));
    expect(readBoard(writeBoard(dotted))).toEqual(dotted);
    expect(writeBoard(dotted.map(item => setPattern(item, 'solid')))).toEqual(writeBoard(solid));
    expect(source(writeBoard(solid))).not.toContain('pattern');
    const swapped = (item: BoardItem, saved: string) => readBoard(new TextEncoder().encode(source(writeBoard([item])).replace('"pattern":"dotted"', () => saved)));
    for (const item of dotted) {
      expect(swapped(item, '"dotted":true')).toEqual([item]);
      expect(swapped(item, '"pattern":"dashed"')).toEqual([setPattern(item, 'dashed')]);
      for (const wrong of ['"dotted":false', '"dotted":1', '"pattern":null', '"pattern":"solid"', '"pattern":"wavy"']) expect(swapped(item, wrong)).toBeUndefined();
    }
  });
  it('stays when items change', () => {
    const items = [stroke(), shape(), line()].map(item => setPattern(item, 'dotted')), ids = new Set(items.map(item => item.id)), box = { x: 0, y: 0, width: 100, height: 100 };
    for (const changed of [moveItems(items, ids, 5, 5), rotateItems(items, ids, 30, { x: 0, y: 0 }), copyItems(items, ids, 5, 5), items.map(item => resizeItem(item, box, { ...box, width: 50 }))])
      expect(changed.map(item => item.type !== 'text' && item.pattern)).toEqual(['dotted', 'dotted', 'dotted']);
  });
  it('fits whole gaps to lines and closed shapes at every thickness', () => {
    for (const size of [1, 4, 24, 96]) {
      const all = [...shapeKinds.map(kind => { const dots = places(shapeMarks(shape('a', { pattern: 'dotted', kind, size, width: 1200, height: 900 }))); return [...dots, dots[0]]; }),
        ...lineRoutes.map(route => places(linePath(line({ route, size, pattern: 'dotted', nodes: [{ x: 0, y: 0 }, { x: 1200, y: 900 }] }))))];
      // Straight across a tight corner is shorter than along it.
      for (const dots of all) for (const gap of gaps(dots)) { expect(gap).toBeGreaterThan(size * 1.4); expect(gap).toBeLessThan(size * 2.6 + 1.5); }
    }
  });
  it('puts dots on corners and ends, and one where there is no length', () => {
    expect(places(shapeMarks(shape('a', { pattern: 'dotted' })))).toEqual(expect.arrayContaining([[0, 0], [100, 0], [100, 60], [0, 60]]));
    const ends = places(linePath(line({ pattern: 'dotted' })));
    expect([ends[0], ends.at(-1)]).toEqual([[100, 30], [200, 30]]);
    expect(places(linePath(line({ pattern: 'dotted', nodes: [{ x: 5, y: 5 }, { x: 5, y: 5 }] })))).toEqual([[5, 5]]);
    expect(places(shapeMarks(shape('a', { pattern: 'dotted', width: 0, height: 0 })))).toEqual([[0, 0]]);
    expect(headPath(line({ pattern: 'dotted' }))).toBe(headPath(line()));
  });
  it('draws pen ink as discs as wide as it is, spaced to match', () => {
    expect(discs(strokePath(pen([[10, 10, .5]])))).toEqual([[10, 10, 2]]);
    const even = discs(strokePath(pen([[0, 0, .5], [7, 0, .5], [100, 0, .5]])));
    for (const gap of gaps(even)) expect(gap).toBeCloseTo(9);
    const wider = discs(strokePath(pen([[0, 0, 0], [200, 0, 1]])));
    expect(wider.at(-1)![2]).toBeGreaterThan(wider[0][2] * 4);
    expect(gaps(wider).at(-1)).toBeGreaterThan(gaps(wider)[0] * 2);
  });
  it('never moves the dots before the last as a stroke grows', () => {
    const points = Array.from({ length: 120 }, (_, i): [number, number, number] => [i * 3 + Math.sin(i) * 2, Math.sin(i / 9) * 60, .5 + Math.sin(i / 5) / 2]);
    let before: number[][] = [];
    for (let i = 1; i <= points.length; i++) {
      const now = discs(strokePath(pen(points.slice(0, i))));
      expect(now.slice(0, Math.max(0, before.length - 1))).toEqual(before.slice(0, -1));
      before = now;
    }
    expect(before.length).toBeGreaterThan(20);
  });
  it('is found and erased as if solid', () => {
    const solid = line({ size: 14 }), dotted = setPattern(solid, 'dotted');
    for (let x = 95; x < 205; x += 2) expect(itemTouches(dotted, { x, y: 36 }, { x, y: 36 }, 1)).toBe(itemTouches(solid, { x, y: 36 }, { x, y: 36 }, 1));
  });
  it('is saved as the board draws it, over a fill, and can darken', () => {
    const [box, ink, arrow] = [shape('a', { filled: true, rotation: 30, color: 'red' }), stroke(), line()].map(item => setPattern(item, 'dotted')) as [BoardShape, BoardStroke, BoardLine];
    const svg = sanitizedSvg(writeBoard([box, ink, arrow]).buffer as ArrayBuffer);
    const paths = [...new DOMParser().parseFromString(svg, 'image/svg+xml').querySelectorAll('path')];
    expect(paths.map(path => path.getAttribute('d'))).toEqual([shapePath(box), shapeMarks(box), strokePath(ink), linePath(arrow), headPath(arrow)]);
    expect(paths[0].getAttribute('stroke')).toBeNull();
    expect(paths[1].getAttribute('stroke-linecap')).toBe('round');
    expect(paths[1].getAttribute('transform')).toBe(paths[0].getAttribute('transform'));
    expect(darkBoard(svg)).toContain('stroke="#f08a7e"');
    expect(darkBoard(svg)).not.toMatch(/#322b2c|#c0392f/);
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

describe('attached lines in a session', () => {
  const label = text('Label', 'label') as BoardText;
  const arrow: BoardItem = { id: 'arrow', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 300, y: 300 }, { x: 5, y: 60 }], tail: false, head: true, to: { id: 'label', side: 'left', at: .5 } };
  it('stay attached while text is retyped, even when an embed is drawn meanwhile', async () => {
    const board = new BoardSession('/v', '', 0, '', [label, arrow]);
    board.type({ ...label, text: '' });
    board.embedShown('![[A.png]]', { width: 10, height: 10, svg: '' });
    expect(board.items[1]).toHaveProperty('to');
    board.type({ ...label, text: 'New' });
    board.stopTyping();
    expect(board.items[1]).toHaveProperty('to');
    await board.settle();
  });
  it('are put back in place by undo', async () => {
    const picture = { ...label, text: '![[A.png]]' };
    const board = new BoardSession('/v', '', 0, '', [picture, arrow]);
    board.embedShown('![[A.png]]', { width: 10, height: 100, svg: '' });
    board.replace(moveItems(board.items, new Set(['label']), 0, 50));
    board.embedShown('![[A.png]]', { width: 10, height: 200, svg: '' });
    board.undo();
    expect((board.items[1] as BoardLine).nodes[1].y).toBe(150);
    await board.settle();
  });
});

it('keeps a preview for each size of rendered Markdown', () => {
  const table = '| a |\n| - |\n| b |';
  const items = [text(table, 'small'), { ...text(table, 'large'), size: 40 }] as BoardText[];
  const small = new Map([[table, { width: 50, height: 60, svg: '<g/>' }]]);
  expect(textBounds(items[1], undefined, small)).toMatchObject({ width: 124, height: 120 });
  const both = new Map([...small, [`40|${table}`, { width: 90, height: 130, svg: '<g/>' }]]);
  const read = readPreviews(writeBoard(items, undefined, both));
  expect(items.map(item => textBounds(item, undefined, read).height)).toEqual([60, 130]);
});

describe('resizing text and embeds', () => {
  const measure = (value: string, size: number) => [...value].length * size / 2;
  const box = (value: string, more: Partial<BoardText> = {}) => ({ ...text(value), ...more }) as BoardText;
  const shown = (item: BoardText) => textRows(item, measure).map(row => row.pieces.map(piece => piece.text).join(''));
  const drawn = (key: string, width: number, height: number) => new Map([[key, { width, height, svg: '<g/>' }]]);

  it('wraps words, long words, bullets and Japanese at the width', () => {
    expect(shown(box('one two three', { width: 80 }))).toEqual(['one two', 'three']);
    expect(shown(box('abcdefghijkl', { width: 50 }))).toEqual(['abcde', 'fghij', 'kl']);
    expect(shown(box('日本語日本語', { width: 40 })).join('')).toBe('日本語日本語');
    expect(shown(box('日本語日本語', { width: 40 })).length).toBeGreaterThan(1);
    const [first, second] = textRows(box('- one two', { width: 60 }), measure);
    expect([first.indent, second.indent]).toEqual([0, 20]);
    expect(shown(box('a **bold word** b', { width: 60 })).join(' ').replace(/ +/g, ' ')).toBe('a bold word b');
  });
  it('uses the same rows for bounds, caret offsets and the saved picture', () => {
    const item = box('one two three', { width: 80 });
    expect(textBounds(item, measure)).toEqual({ x: -1, y: 50, width: 92, height: 2 * 20 * lineHeight });
    expect(textOffset(item, 5, 50 + 30, measure)).toBe(8);
    expect(textOffset(item, 900, 55, measure)).toBe(7);
    const file = writeBoard([item], measure);
    expect(source(file).replace(/<metadata.*<\/metadata>/, '').match(/<tspan/g)).toHaveLength(2);
    expect(readBoard(file)).toEqual([item]);
  });
  it('leaves room beside text in proportion to its largest line, but none beside a lone embed', () => {
    expect(textBounds(box('Hi'), measure)).toMatchObject({ x: -1, width: 32 });
    expect(textBounds(box('Hi', { size: 40 }), measure)).toMatchObject({ x: -7, width: 64 });
    expect(textBounds(box('# Hi'), measure).x).toBeLessThan(-1);
    expect(textBounds(box('![[A.png]]'), measure, drawn('![[A.png]]', 200, 108))).toMatchObject({ x: 5, width: 200 });
    const tied: BoardLine = { id: 'l', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 200, y: 60 }, { x: 25, y: 60 }], head: true, tail: false, to: { id: 't', side: 'right', at: .5 } };
    expect((followAnchors([box('Hi'), tied], measure)[1] as BoardLine).nodes[1].x).toBe(31);
  });
  it('rejects malformed sizes', () => {
    const file = source(writeBoard([box('Hi', { width: 80 })]));
    for (const width of ['0', '-1', '"80"', 'null']) expect(readBoard(new TextEncoder().encode(file.replace('"width":80', `"width":${width}`))), width).toBeUndefined();
  });
  it('rewraps from the sides and scales from the corners', () => {
    const item = box('one two three'), from = textBounds(item, measure);
    const side = resizeText(item, { x: -1, y: 0 }, from, { width: 92, height: from.height }, measure);
    expect(side).toMatchObject({ size: 20, width: 80, x: from.x + from.width - 86, y: 50 });
    const corner = resizeText(side, { x: 1, y: 1 }, textBounds(side, measure), { width: 184, height: 108 }, measure);
    expect(corner).toMatchObject({ size: 40, width: 160 });
    expect(shown(corner)).toEqual(shown(side));
  });
  it('writes picture sizes into the source and leaves the rest alone', () => {
    expect(sizeEmbed('![[A.png]]', 300)).toBe('![[A.png|300]]');
    expect(sizeEmbed('![[A.png#invert|Plan|300x200]]', 150, 100)).toBe('![[A.png#invert|Plan|150x100]]');
    expect(sizeEmbed('![](a.png)', 300)).toBe('![300](a.png)');
    expect(sizeEmbed('![Plan](a.png#invert "T")', 300)).toBe('![Plan|300](a.png#invert "T")');
    expect(sizeEmbed('![[A.png|Plan|300]]')).toBe('![[A.png|Plan]]');
    const item = box('![[A.png|Plan]]'), previews = drawn(item.text, 200, 108), from = textBounds(item, measure, previews);
    const next = resizeText(item, { x: 1, y: 0 }, from, { width: 400, height: from.height }, measure, previews);
    expect(next.text).toBe('![[A.png|Plan|400]]');
    expect(next).not.toHaveProperty('width');
    expect(textBounds(next, measure, previews)).toMatchObject({ width: 400, height: 208 });
  });
  it('stretches notes freely, and keeps their previews apart by size', () => {
    const item = box('![[Note]]'), previews = drawn(item.text, 300, 200);
    const next = resizeText(item, { x: 1, y: 1 }, textBounds(item, measure, previews), { width: 420, height: 120 }, measure, previews);
    expect(next).toMatchObject({ text: '![[Note]]', width: 420, height: 120 });
    const both = new Map([...previews, ['' + ':420:120|![[Note]]', { width: 420, height: 120, svg: '<rect/>' }]]);
    const read = readPreviews(writeBoard([item, { ...next, id: 'u' }], measure, both));
    expect([...read.keys()]).toEqual([...both.keys()]);
  });
  it('knows what each embed is', () => {
    const kind = (value: string) => embedKind(readText(value)[0]);
    expect(['![[A.png]]', '![[A.mp4]]', '![[A.mp3]]', '![[A.pdf]]', '![[Note]]', '![](https://example.test/a.png)'].map(kind)).toEqual(['picture', 'picture', 'bar', 'box', 'box', 'fixed']);
  });
  it('holds a group to what its text can take', () => {
    expect(limitScale([shape(), box('Hi')], .1)).toBe(.4);
    expect(limitScale([shape()], .1)).toBe(.1);
  });
});

describe('rotation', () => {
  const square: BoardShape = { id: 'square', type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 0, y: 0, width: 100, height: 40 };
  const only = new Set(['square']);
  it('turns items about a point, and back again', () => {
    const [turned] = rotateItems([square], only, 90, { x: 0, y: 0 }) as BoardShape[];
    expect(turned).toMatchObject({ rotation: 90, x: -70, y: 30 });
    expect(rotateItems([turned], only, -90, { x: 0, y: 0 })[0]).toEqual(square);
    expect(itemBounds(turned)).toMatchObject({ x: expect.closeTo(-40), y: expect.closeTo(0), width: expect.closeTo(40), height: expect.closeTo(100) });
  });
  it('survives saving, and draws the turn', () => {
    const bytes = writeBoard([{ ...square, rotation: 30 }]);
    expect(readBoard(bytes)).toEqual([{ ...square, rotation: 30 }]);
    expect(new TextDecoder().decode(bytes)).toContain('rotate(30 50 20)');
  });
  it('keeps the opposite side still when resized', () => {
    const before = { ...square, rotation: 30 }, after = resizeRotated(before, { x: 1, y: 0 }, square, { ...square, width: 160 });
    const corners = [before, after].map(item => frameCorners(item, 30));
    for (const i of [0, 3]) { expect(corners[1][i].x).toBeCloseTo(corners[0][i].x); expect(corners[1][i].y).toBeCloseTo(corners[0][i].y); }
    expect(after.width).toBe(160);
  });
  it('knows which handles scale what they hold', () => {
    const text = (text: string): BoardText => ({ id: 'text', type: 'text', color: 'ink', size: 20, x: 0, y: 0, text });
    expect([handleScales([text('Words')], { x: 1, y: 1 }), handleScales([text('Words')], { x: 1, y: 0 })]).toEqual([true, false]);
    expect(handleScales([text('![[A.png]]')], { x: 1, y: 0 })).toBe(true);
    expect([handleScales([text('![[Note]]')], { x: 1, y: 1 }), handleScales([square], { x: 1, y: 1 }), handleScales([square, text('Words')], { x: 1, y: 0 })]).toEqual([false, false, true]);
  });
});
