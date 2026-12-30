// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readBoard, strokePath, writeBoard, type BoardStroke } from './board';
import { Ink, inkWidth, TabletPen, type PenSample } from './pen-ink';

/** The settled value of a straight stroke at one speed (pixels per millisecond), pressure and report interval. */
function settled(pen: boolean, pressure: number, speed: number, every = 5) {
  const ink = new Ink(pen, 20);
  let value = 0;
  for (let time = 0; time <= 600; time += every) value = ink.add({ x: time * speed, y: 0, pressure, time });
  return value;
}

describe('ink', () => {
  it('thickens with pressure, most of all for a light hand', () => {
    const values = [.05, .2, .35, .6, 1].map(pressure => settled(true, pressure, .3));
    expect(values).toEqual([...values].sort((a, b) => a - b));
    expect(values[0]).toBeLessThan(.2);
    // Ordinary writing is about the chosen thickness.
    expect(inkWidth(values[2])).toBeGreaterThan(.8);
    expect(inkWidth(values[2])).toBeLessThan(1.15);
    expect(inkWidth(values[4])).toBeGreaterThan(1.4);
  });
  it('thins with speed, with or without pressure', () => {
    expect(settled(true, .5, 3)).toBeLessThan(settled(true, .5, .2) - .15);
    // A quick line is about half as thick as writing.
    expect(settled(true, .3, 2.5) / settled(true, .3, .3)).toBeLessThan(.6);
    expect(settled(false, .5, 3)).toBeLessThan(settled(false, .5, .2) - .2);
  });
  it('draws a quick line less than half as wide as a slow one', () => {
    // Measure the outline itself, halfway along: saved values alone don't show how wide it looks.
    const width = (pen: boolean, pressure: number, speed: number) => {
      const ink = new Ink(pen, 20), points = Array.from({ length: 150 }, (_, i): BoardStroke['points'][number] =>
        [i * 4 * speed, 0, ink.add({ x: i * 4 * speed, y: 0, pressure, time: i * 4 })]);
      const n = strokePath({ id: 's', type: 'stroke', color: 'ink', size: 20, pressure: true, points }).match(/-?[\d.]+/g)!.map(Number);
      const end = points.at(-1)![0], ys = n.filter((_, i) => i % 2 && n[i - 1] > end * .4 && n[i - 1] < end * .7);
      return (Math.max(...ys) - Math.min(...ys)) / 20;
    };
    for (const pressure of [.2, .3, .5]) {
      const [slow, quick] = [.3, 2].map(speed => width(true, pressure, speed));
      expect(quick / slow).toBeLessThan(.5);
    }
    const [slow, quick] = [.3, 3].map(speed => width(false, .5, speed));
    expect(quick / slow).toBeLessThan(.5);
  });
  it('keeps thinning with speed down to a tenth, but never under half a pixel', () => {
    const at = (size: number, speed: number) => {
      const ink = new Ink(true, size);
      let value = 0;
      for (let time = 0; time <= 600; time += 4) value = ink.add({ x: time * speed, y: 0, pressure: .15, time });
      return inkWidth(value);
    };
    expect(at(20, 4)).toBeLessThan(at(20, 2) * .85);
    expect(at(20, 50)).toBeGreaterThanOrEqual(.1);
    expect(at(20, 50)).toBeLessThan(.12);
    expect(at(2, 50) * 2).toBeCloseTo(.5, 2);
  });
  it('saves and draws ink thinner than older versions could', () => {
    const points = Array.from({ length: 40 }, (_, i): BoardStroke['points'][number] => [i * 5, 0, -.14]);
    const stroke: BoardStroke = { id: 's', type: 'stroke', color: 'ink', size: 20, pressure: true, points };
    const [read] = readBoard(writeBoard([stroke]))!;
    expect(read).toEqual(stroke);
    const ys = strokePath(read as BoardStroke).match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(2.1, 0);
  });
  it('does not depend on how often a device reports', () => {
    for (const pen of [true, false]) expect(settled(pen, .4, 1, 4)).toBeCloseTo(settled(pen, .4, 1, 16), 2);
  });
  it('uses speed for a pen that cannot measure pressure', () => {
    expect(settled(true, .5, 3)).toBe(settled(false, .5, 3));
  });
  it('survives readings with the same or an earlier time', () => {
    const ink = new Ink(true, 20);
    for (const time of [5, 5, 3, 5, 6]) expect(ink.add({ x: time, y: 0, pressure: .3, time })).toBeGreaterThan(0);
  });
  it('keeps growing under a pen held still', () => {
    const ink = new Ink(true, 20), hold = (time: number) => ink.add({ x: 0, y: 0, pressure: .4, time });
    const early = [0, 50, 100].map(hold).at(-1)!, late = [400, 900, 1500].map(hold).at(-1)!;
    expect(late).toBeGreaterThan(early * 1.08);
  });
  const drawn = (points: BoardStroke['points']) => strokePath({ id: 's', type: 'stroke', color: 'ink', size: 10, pressure: true, points });
  const tall = (path: string) => { const ys = path.match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2); return Math.max(...ys) - Math.min(...ys); };
  it('keeps the widest a dot ever was after the pen lifts', () => {
    const press: BoardStroke['points'] = [[0, 0, .02], [0, 0, .5], [.2, 0, 1]];
    const held = tall(drawn(press));
    expect(held).toBeGreaterThan(16);
    expect(tall(drawn([...press, [.3, .1, .6], [.3, .1, .2], [.3, .1, .02]]))).toBeCloseTo(held, 0);
  });
  it('keeps a hard pause within a light line, without holes', () => {
    for (const at of [12, 20, 27]) for (const way of [1, -1]) {
      const points = Array.from({ length: 40 }, (_, i) => [i * 3 * way, 0, .1]) as BoardStroke['points'];
      points.splice(at, 0, [at * 3 * way, 0, .6], [at * 3 * way, 0, 1], [at * 3 * way, 0, .5]);
      const path = drawn(points);
      expect(tall(path)).toBeGreaterThan(16);
      // Count how often the whole path winds around places inside the pause.
      const loops = path.split('Z').filter(Boolean).map(loop => { const n = loop.match(/-?[\d.]+/g)!.map(Number); return Array.from({ length: n.length / 2 }, (_, i) => [n[i * 2], n[i * 2 + 1]]); });
      for (const [dx, dy] of [[.3, .2], [2, .4], [-2, -.4], [.3, 6], [.3, -6]]) {
        const x = at * 3 * way + dx, y = dy;
        let turns = 0;
        for (const loop of loops) loop.forEach(([ax, ay], i) => {
          const [bx, by] = loop[(i + 1) % loop.length];
          if (ay <= y !== by <= y && ax + (y - ay) * (bx - ax) / (by - ay) > x) turns += by > ay ? 1 : -1;
        });
        expect(turns).not.toBe(0);
      }
    }
  });
  it('leaves no blob where a pen rests at either end of a line', () => {
    for (const rest of [.6, 1]) {
      const line = Array.from({ length: 40 }, (_, i) => [i * 3, 0, .3]) as BoardStroke['points'];
      const plain = tall(drawn(line));
      expect(tall(drawn([[0, 0, rest], [.1, 0, rest], ...line, [117, 0, rest], [117.1, 0, rest]]))).toBeCloseTo(plain, 1);
    }
  });
  it('adds nothing to a line whose pressure changes gently', () => {
    expect(drawn(Array.from({ length: 80 }, (_, i) => [i * 3, 0, i / 80])).match(/M/g)).toHaveLength(1);
  });
  it('draws a hard stroke several times wider than a light one', () => {
    const height = (pressure: number) => {
      const stroke: BoardStroke = { id: 's', type: 'stroke', color: 'ink', size: 10, pressure: true, points: Array.from({ length: 40 }, (_, i) => [i * 5, 0, pressure]) };
      const ys = strokePath(stroke).match(/-?[\d.]+/g)!.map(Number).filter((_, i) => i % 2);
      return Math.max(...ys) - Math.min(...ys);
    };
    expect(height(1) / height(.05)).toBeGreaterThan(4);
  });
});

describe('tablet pens reported as mice', () => {
  const sample = (phase: PenSample['phase'], x: number, pressure = .3): PenSample => ({ phase, x, y: 10, pressure, time: x, eraser: false });
  const mouse = (clientX: number) => ({ pointerType: 'mouse', clientX, clientY: 10 });
  it('gives a press its readings, without the lift', () => {
    const pen = new TabletPen();
    pen.receive(sample('down', 10)); pen.receive(sample('move', 12));
    const contact = pen.press(mouse(10))!;
    expect(contact.take().map(({ x }) => x)).toEqual([10, 12]);
    pen.receive(sample('move', 14)); pen.receive(sample('up', 14, 0));
    expect(contact.take().map(({ x }) => x)).toEqual([14]);
    expect(contact.take()).toEqual([]);
  });
  it('leaves a real mouse alone, even where the pen last touched', () => {
    const pen = new TabletPen();
    expect(pen.press(mouse(10))).toBeUndefined();
    pen.receive(sample('down', 10));
    expect(pen.press(mouse(50))).toBeUndefined();
    expect(pen.press(mouse(10))).toBeDefined();
    expect(pen.press(mouse(10))).toBeUndefined();
  });
  it('keeps quick touches apart when the webview falls behind', () => {
    const pen = new TabletPen();
    for (const x of [10, 100]) { pen.receive(sample('down', x)); pen.receive(sample('move', x + 1)); pen.receive(sample('up', x + 1, 0)); }
    expect(pen.press(mouse(10))!.take().map(({ x }) => x)).toEqual([10, 11]);
    expect(pen.press(mouse(100))!.take().map(({ x }) => x)).toEqual([100, 101]);
  });
});
