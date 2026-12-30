// With Vite running: swift scripts/webkit-smoke.swift scripts/whiteboard.js
async (page) => page.evaluate(async () => {
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: BoardEditor } = await import('/src/BoardEditor.svelte');
  const { newEditorState } = await import('/src/editor.ts');
  const { BoardSession } = await import('/src/board-session.svelte.ts');
  const { readBoard, writeBoard } = await import('/src/board.ts');
  await import('/src/styles.css');
  localStorage.removeItem('writeback.board');
  const target = document.getElementById('app');
  target.style.cssText = 'position: fixed; inset: 0;';
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 60;
  const context = canvas.getContext('2d');
  context.fillStyle = dark ? '#111' : '#eee';
  context.fillRect(0, 0, 60, 60);
  const picture = Uint8Array.from(atob(canvas.toDataURL('image/png').split(',')[1]), char => char.charCodeAt(0)).buffer;
  const session = new BoardSession('/v', '', 0, '', []);
  session.flush = async () => true; // Nothing here may reach a disk.
  let shownMenu;
  const app = mount(BoardEditor, { target, props: { session, mod: 'Ctrl', onMenu: (event, items) => { shownMenu = items; }, onInsertEmbed() {}, embeds: {
    stamp: () => '', open() {}, follow() {}, missing: () => false,
    state: source => newEditorState(source, { anchor: 0, head: 0 }, true, false, { readOnly: true, onUpdate() {}, follow() {}, loadImage: async () => picture,
      wiki: { source: 'Board.md', resolve: id => id }, embeds: { read: async () => Array(12).fill('A line of the note').join('\n\n'), follow() {} } }),
  } } });
  const settle = () => new Promise(resolve => setTimeout(resolve, 30));
  const assert = (condition, message) => { if (!condition) throw new Error(`${message}: ${JSON.stringify(session.items)}`); };
  const near = (a, b, by = .11) => Math.abs(a - b) <= by;
  await settle();
  const board = target.querySelector('.board');
  const screen = ([x, y]) => {
    const rect = board.getBoundingClientRect(), { view } = session;
    return { clientX: rect.left + (x - view.x) * view.zoom, clientY: rect.top + (y - view.y) * view.zoom };
  };
  /** Where the middle of a handle is on the board. The overlay is drawn in screen pixels. */
  const spotOf = node => {
    const number = name => Number(node.getAttribute(name) ?? 0), { view } = session;
    const [x, y] = node.localName === 'circle' ? [number('cx'), number('cy')] : [number('x') + number('width') / 2, number('y') + number('height') / 2];
    return [x / view.zoom + view.x, y / view.zoom + view.y];
  };
  const pointer = (type, at, keys = {}) => {
    const point = screen(at);
    const under = document.elementFromPoint(point.clientX, point.clientY);
    (board.contains(under) ? under : board).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse', button: 0, buttons: 1, ...point, ...keys }));
  };
  const drag = async (from, to, keys, release = true) => {
    pointer('pointerdown', from, keys?.shiftKey ? { ...keys, shiftKey: false } : keys);
    for (let i = 1; i <= 4; i++) pointer('pointermove', [from[0] + (to[0] - from[0]) * i / 4, from[1] + (to[1] - from[1]) * i / 4], keys);
    if (release) pointer('pointerup', to, keys);
    await settle();
  };
  const click = async at => { pointer('pointerdown', at); pointer('pointerup', at); await settle(); };
  const press = async name => { target.querySelector(`.board-tools [aria-label="${name}"]`).click(); await settle(); };
  const key = async (name, keys = {}) => {
    target.querySelector('.board-input .cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...keys }));
    await settle();
  };
  const last = () => session.items.at(-1);
  const find = id => session.items.find(item => item.id === id);
  try {
    // Sketching, straight lines and thickness.
    await press('Pen'); await press('Thickness'); await press('8 px');
    await drag([40, 40], [140, 60]);
    assert(last().type === 'stroke' && last().size === 8, 'A stroke ignored the thickness');
    await drag([40, 90], [143, 97], { altKey: true });
    assert(last().type === 'line' && last().nodes.length === 2 && !last().head && near(last().nodes[1].x, 143), 'Alt did not draw a plain straight line');

    // Snapping works without showing the grid, and showing it doesn't turn snapping on.
    await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });
    await drag([43, 121], [143, 137], { altKey: true });
    assert(!target.querySelector('svg.grid') && last().nodes.every(({ x, y }) => x % 27 === 0 && y % 27 === 0), 'A hidden grid did not snap');
    await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });
    await key("'", { code: 'Quote', ctrlKey: true });
    await drag([43, 121], [143, 137], { altKey: true });
    assert(target.querySelector('svg.grid') && last().nodes[0].x === 43, 'Showing the grid turned snapping on');
    await key("'", { code: 'Quote', ctrlKey: true });
    await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });

    // The grid and angles.
    assert(!target.querySelector('svg.grid'), 'The grid should start hidden');
    await key("'", { code: 'Quote', ctrlKey: true });
    const lines = () => target.querySelector('svg.grid path').getAttribute('d').match(/M/g).length;
    const before = lines();
    assert(before > 10, 'The grid did not appear');
    await press('Zoom out'); await press('Zoom out');
    assert(session.view.zoom === .5 && lines() < before * 1.8, 'The grid did not thin out when zoomed out');
    await key('0', { ctrlKey: true });
    await drag([40, 121], [143, 137], { altKey: true });
    assert(last().nodes.every(({ x, y }) => x % 27 === 0 && y % 27 === 0), 'A line did not snap to the grid');
    await press('Grid');
    const gridStyle = async name => { [...target.querySelectorAll('[aria-label="Grid style"] button')].find(button => button.textContent === name).click(); await settle(); };
    await gridStyle('Dots');
    assert(target.querySelector('svg.grid.dots path').getAttribute('d').includes('h.01'), 'The grid did not change to dots');
    await gridStyle('Lines');
    assert(!target.querySelector('svg.grid.dots'), 'The grid did not change back to lines');
    await press('Snap angles to 15°');
    await drag([54, 162], [117, 220], { altKey: true });
    let [a, b] = last().nodes;
    assert(near(b.x - a.x, b.y - a.y) && near(b.x / 27, Math.round(b.x / 27), .01), 'A line did not keep to 45 degrees');
    await drag([43, 183], [104, 197], { altKey: true, ctrlKey: true });
    assert(last().nodes[0].x === 43 && near(last().nodes[1].y, 197), 'The key to ignore snapping did not work');

    // A line of new text is one grid step tall, and its handles are on the grid.
    await press('Text'); await click([603, 253]);
    assert(target.querySelector('.board-input:not(.idle)'), 'The text tool did not show a caret');
    document.execCommand('insertText', false, 'One line'); await settle();
    const words = last();
    assert(words.type === 'text' && words.size === 20 && words.x % 27 === 0 && words.y % 27 === 0, 'New text is not on the grid');
    await key('Escape');
    await press('Select');
    await click([words.x + 30, words.y + 10]);
    const tops = [...target.querySelectorAll('rect.handle')].map(node => spotOf(node)[1]);
    assert(tops.length === 6 && near(Math.min(...tops), words.y, .01) && near(Math.max(...tops), words.y + 27, .01), `Text handles are off the grid at ${tops}`);
    assert(near(target.querySelector(`[data-board-text="${words.id}"]`).getBoundingClientRect().height, 27, .05), 'A line of text is not one step tall');
    await key('Delete');

    // Shapes, equal sides, moving and resizing.
    await press('Shape'); await press('Rectangle');
    await drag([281, 79], [402, 161]);
    const left = last().id;
    assert(last().type === 'shape' && last().x === 270 && last().y === 81 && last().width === 135 && last().height === 81, 'A rectangle did not snap');
    await press('Ellipse');
    assert(find(left).kind === 'ellipse', 'The menu did not change the selected shape');
    await press('Rectangle');
    await key('Escape');
    await press('Shape'); await press('Ellipse');
    await drag([560, 100], [650, 130], { shiftKey: true });
    const right = last().id;
    assert(last().width === last().height && last().width > 0, 'Shift did not keep the sides equal');

    // Arrows that attach, and follow.
    await press('Line or arrow'); await press('Curve');
    await drag([403, 141], [558, 146]);
    const arrow = last().id;
    assert(last().type === 'line' && last().from?.id === left && last().to?.id === right && last().from.side === 'right' && last().to.side === 'left' && last().head, 'An arrow did not attach at both ends');
    const end = find(arrow).nodes.at(-1), top = find(right).y;
    await press('Select');
    await drag([560 + find(right).width / 2, top], [560 + find(right).width / 2, top + 80]);
    assert(find(right).y === top + 81 && near(find(arrow).nodes.at(-1).y, end.y + 81), 'The arrow did not follow the moved ellipse');
    await click([350, 80]);
    assert(target.querySelectorAll('.handle').length === 8, 'A selected shape has no resize handles');
    await drag([406, 120], [446, 120]);
    assert(find(left).width === 162 && near(find(arrow).nodes[0].x, 432), 'The arrow did not follow the resized edge');
    await key('z', { ctrlKey: true });
    assert(find(left).width === 135 && near(find(arrow).nodes[0].x, 405), 'One undo did not restore the shape and its arrow');

    // Editing nodes: slide an attached end, add one, remove it, let go of an end.
    await press('Select');
    const middle = () => spotOf(target.querySelector('.handle.middle'));
    const from = find(arrow).nodes[0], to = find(arrow).nodes.at(-1);
    await click([(from.x + to.x) / 2, (from.y + to.y) / 2]);
    assert(target.querySelector('.handle.middle'), 'A selected arrow has no node handles');
    await drag([from.x, from.y], [402, 100]);
    assert(find(arrow).from?.side === 'right' && find(arrow).from.at < .4 && find(arrow).nodes[0].x === 405, 'An attached end did not slide along the edge');
    await drag(middle(), [480, 320]);
    assert(find(arrow).nodes.length === 3 && find(arrow).nodes[1].x === 486 && find(arrow).nodes[1].y === 324, 'Dragging a middle did not add a node');
    await click([486, 324]); await key('Delete');
    assert(find(arrow)?.nodes.length === 2, 'Delete did not remove just the active node');
    const loose = find(arrow).nodes.at(-1);
    await drag([loose.x, loose.y], [500, 400]);
    assert(!find(arrow).to && find(arrow).from, 'Dragging an end away did not detach it');
    await press('Elbow');
    assert(find(arrow).route === 'elbow' && find(arrow).from, 'Changing the route lost the selection or the attachment');

    // Shortcuts start something new without touching the selection, and leave text being written alone.
    const isOn = name => target.querySelector(`.board-tools [aria-label="${name}"]`).getAttribute('aria-pressed') === 'true';
    const type = async text => { document.execCommand('insertText', false, text); await settle(); };
    await press('Select');
    await click([find(right).x + find(right).width / 2, find(right).y]);
    await key('r', { code: 'KeyR' });
    assert(isOn('Shape') && find(right).kind === 'ellipse', 'The rectangle shortcut changed the selected ellipse');
    for (const [letter, name] of [['v', 'Select'], ['e', 'Erase'], ['l', 'Line or arrow'], ['a', 'Line or arrow'], ['t', 'Text'], ['p', 'Pen']]) {
      await key(letter, { code: `Key${letter.toUpperCase()}` });
      assert(isOn(name), `${letter} did not choose ${name}`);
      if ('la'.includes(letter)) assert(JSON.parse(localStorage.getItem('writeback.board')).head === (letter === 'a'), `${letter} chose the wrong kind of line`);
    }
    await key(']', { code: 'BracketRight' });
    assert(JSON.parse(localStorage.getItem('writeback.board')).size === 14, 'The thickness shortcut did not work');
    await key('[', { code: 'BracketLeft' });
    const untyped = session.items.length;
    await type('p');
    assert(session.items.length === untyped, 'Typing outside a text box made text');
    await press('Select');
    await click([800, 560]); await click([800, 560]);
    assert(target.querySelector('.board-input:not(.idle)'), 'A double-click did not place a caret');
    await key('e', { code: 'KeyE' });
    assert(isOn('Select'), 'A shortcut ran while a caret was placed');
    await type('erase'); await key('p', { code: 'KeyP' });
    assert(isOn('Select') && last().text === 'erase', 'A shortcut ran while typing');
    await key('Escape'); session.undo(); await settle();
    assert(session.items.length === untyped, 'Text was not one undo step');

    // Selecting items of one kind opens their menu, which changes them all.
    const previous = session.items;
    const line = (id, y, head) => ({ id, type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 100, y }, { x: 300, y }], tail: false, head });
    session.replace([line('one', 100, true), line('two', 200, false), { id: 'box', type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 100, y: 300, width: 100, height: 60 }]);
    const menu = () => target.querySelector('.popover')?.getAttribute('aria-label');
    const state = name => target.querySelector(`.popover [aria-label="${name}"]`).getAttribute('aria-pressed');
    await press('Select');
    assert(!menu(), 'A menu opened with nothing selected');
    await drag([60, 60], [340, 240]);
    assert(menu() === 'Line options' && state('Arrow at end') === 'mixed', 'Selecting lines did not open their menu');
    await press('Arrow at end');
    assert(find('one').head && find('two').head && state('Arrow at end') === 'true', 'A mixed group did not turn on together');
    await press('Arrow at end'); await press('Arrow at start'); await press('Curve');
    assert(['one', 'two'].every(id => !find(id).head && find(id).tail && find(id).route === 'curve') && menu() === 'Line options', 'The menu did not change every line');
    await key('z', { ctrlKey: true });
    assert(['one', 'two'].every(id => find(id).route === 'straight'), 'A group change was not one undo step');
    await press('Colour'); await press('Red');
    assert(['one', 'two'].every(id => find(id).color === 'red') && menu() === 'Line options', 'Colouring lost the group or its menu');
    // An arrow without arrows is a line, for what comes next as well as the selection.
    if (find('one').head) await press('Arrow at end');
    if (find('one').tail) await press('Arrow at start');
    assert(!find('one').head && !find('one').tail && menu() === 'Line options', 'Removing both arrows did not make plain lines');
    await press('Arrow at end');
    assert(find('one').head && menu() === 'Line options', 'Adding an arrow did not make arrows');

    // Context menus suit what is under the pointer and the whole selection.
    const context = async at => { shownMenu = undefined; pointer('contextmenu', at, { button: 2 }); await settle(); return shownMenu?.map(item => item?.label); };
    const pick = async label => { shownMenu.find(item => item?.label === label).run(); await settle(); };
    assert((await context([200, 100])).includes('Delete 2 lines'), 'Right-clicking one of a group lost the group');
    await pick('Remove arrow at end');
    assert(!find('one').head && !find('two').head, 'The context menu did not change the group');
    assert((await context([150, 300])).includes('Fill') && menu() === 'Shape options', 'Right-clicking a shape did not select it');
    await pick('Change to diamond'); await context([150, 300]); await pick('Send to back');
    assert(find('box').kind === 'diamond' && session.items[0].id === 'box', 'Shape actions did not work');
    const blank = await context([600, 60]);
    assert(blank.includes('Select all') && blank.includes('Hide grid') && !blank.includes('Delete') && !target.querySelector('.outline'), 'The board has no menu of its own');
    await pick('Select all');
    assert((await context([200, 100])).includes('Select only 2 lines'), 'A mixed selection cannot be narrowed');
    await pick('Select only 2 lines');
    assert(menu() === 'Line options', 'Narrowing did not leave the lines');
    session.replace(session.items.map(item => item.id === 'box' ? { ...item, kind: 'rectangle' } : item));

    await drag([60, 60], [340, 400]);
    assert(!menu(), 'A mixed selection opened a menu');
    await click([150, 300]);
    assert(menu() === 'Shape options', 'Selecting a shape did not open its menu');
    await key('Escape');
    assert(!menu() && !target.querySelector('.outline'), 'Escape did not clear the selection and its menu');
    session.replace(previous);
    await press('Pen'); await press('Colour'); await press('Black');

    // Tooltips name a control and its keys.
    const erase = target.querySelector('[aria-label="Erase"]');
    erase.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await new Promise(resolve => setTimeout(resolve, 550));
    const label = target.querySelector('.board-tip'), box = label?.getBoundingClientRect();
    assert(label?.textContent === 'EraseE' && box.bottom < erase.getBoundingClientRect().top && box.left >= 0, 'The tooltip is missing or misplaced');
    erase.closest('.board-tools').dispatchEvent(new PointerEvent('pointerleave'));
    assert(!target.querySelector('.board-tip'), 'The tooltip stayed');

    // Escape also abandons a line started over text, and typing or undo can't disturb a drag.
    session.add({ id: 'label', type: 'text', color: 'ink', size: 20, x: 600, y: 420, text: 'A label' });
    const amount = session.items.length;
    await press('Line or arrow');
    await drag([610, 432], [760, 500], {}, false);
    await key('Escape');
    pointer('pointerup', [760, 500]); await settle();
    assert(session.items.length === amount, 'Escape did not abandon a line started over text');
    await press('Select');
    await drag([610, 432], [650, 472], {}, false);
    await key('z', { ctrlKey: true });
    assert(find('label'), 'Undo ran during a drag');
    session.undo();
    pointer('pointermove', [670, 480]); pointer('pointerup', [670, 480]); await settle();
    assert(!find('label') && !target.querySelector('.outline'), 'A drag outlived its item');

    // Escape abandons a drag; deleting a shape frees its arrow; erasing takes the whole arrow.
    const count = session.items.length;
    await press('Shape'); await key('Escape');
    await drag([700, 300], [800, 380], {}, false);
    await key('Escape');
    pointer('pointerup', [800, 380]); await settle();
    assert(session.items.length === count, 'Escape did not abandon the shape');
    await press('Select');
    await click([350, 80]); await key('Delete');
    assert(!find(left) && find(arrow) && !find(arrow).from, 'Deleting a shape did not free its arrow');
    assert(JSON.stringify(readBoard(writeBoard(session.items)).map(item => item.id)) === JSON.stringify(session.items.map(item => item.id)), 'The board did not survive saving');
    const tip = find(arrow).nodes.at(-1);
    await press('Erase');
    await drag([tip.x - 20, tip.y - 20], [tip.x + 20, tip.y + 20]);
    assert(!find(arrow), 'The eraser missed an arrow');

    // Lines are trimmed where they cross, in one undo step, with the part to go faded until release.
    const bar = (id, a, b) => ({ id, type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [a, b], tail: false, head: false });
    const drawing = session.items;
    session.replace([bar('across', { x: 200, y: 200 }, { x: 400, y: 200 }), bar('down', { x: 300, y: 100 }, { x: 300, y: 300 })]);
    await settle();
    await drag([350, 180], [350, 220], {}, false);
    assert(target.querySelectorAll('g.erased path').length === 1 && target.querySelectorAll('.board-items path.line').length === 3, 'The part to erase was not shown');
    pointer('pointerup', [350, 220]); await settle();
    assert(session.items.length === 2 && near(find('across').nodes[1].x, 300) && find('down').nodes[1].y === 300, 'The eraser did not trim a line at its crossing');
    session.undo();
    assert(find('across').nodes[1].x === 400, 'Undo did not restore a trimmed line');
    session.replace(drawing); await settle();
    assert(JSON.parse(localStorage.getItem('writeback.board')).size === 8, 'Options were not remembered');

    // Pictures blend into the paper, as they do in notes, and arrows follow them when dragged.
    session.replace([{ id: 'picture', type: 'text', color: 'ink', size: 20, x: 200, y: 200, text: '![[A.png]]' },
      { id: 'pointer', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 400, y: 400 }, { x: 200, y: 220 }], tail: false, head: true, to: { id: 'picture', side: 'left', at: .5 } }]);
    await press('Pen');
    const image = () => target.querySelector('.board-embed .wb-image img');
    for (let i = 0; i < 80 && !image()?.dataset.imageBackground; i++) await settle();
    const look = getComputedStyle(image());
    assert(look.mixBlendMode === (dark ? 'screen' : 'multiply') && look.filter !== 'none', 'A picture did not blend into the board');
    await new Promise(resolve => setTimeout(resolve, 450));
    const pin = find('pointer').nodes[1].y;
    const at = screen([230, 230]), hit = document.elementFromPoint(at.clientX, at.clientY);
    const pressed = `${hit?.tagName}.${hit?.className} in ${hit?.closest('[data-board-embed]')?.outerHTML.slice(0, 200)}, ${image()?.complete}, ${JSON.stringify(image()?.getBoundingClientRect())}, zoom ${session.view.zoom}`;
    await press('Select');
    await drag([230, 230], [270, 270]);
    assert(find('picture').x === 243 && find('picture').y === 243 && near(find('pointer').nodes[1].y, pin + 43), `An arrow did not follow a dragged picture (pressed ${pressed})`);

    // Handles: pictures and text keep their proportions, text rewraps from its sides, and notes stretch.
    await press('Select');
    const handle = (x, y) => {
      const nodes = [...target.querySelectorAll('rect.handle')].map(spotOf);
      const pick = (axis, way) => { const all = nodes.map(node => node[axis]), low = Math.min(...all), high = Math.max(...all); return way < 0 ? low : way ? high : (low + high) / 2; };
      const want = [pick(0, x), pick(1, y)];
      // The side handles of text stand a little further out than its corners.
      const away = node => Math.hypot(node[0] - want[0], node[1] - want[1]);
      return nodes.filter(node => away(node) < 7).sort((a, b) => away(a) - away(b))[0];
    };
    const pull = async (x, y, dx, dy, keys = { ctrlKey: true }, release = true) => {
      const start = handle(x, y);
      assert(start, `There is no handle at ${x},${y}`);
      await drag(start, [start[0] + dx, start[1] + dy], keys, release);
    };
    const count8 = () => target.querySelectorAll('rect.handle').length;
    const boxOf = id => { const rect = target.querySelector(`[data-board-text="${id}"]`).getBoundingClientRect(), { zoom } = session.view; return { width: rect.width / zoom, height: rect.height / zoom }; };
    const wait = () => new Promise(resolve => setTimeout(resolve, 450));
    await wait(); // A click straight after a drag would count as a double-click.
    await click([find('picture').x + 30, find('picture').y + 30]);
    assert(count8() === 8, 'A selected picture has no handles');
    const small = boxOf('picture');
    await pull(1, 0, 60, 0);
    assert(find('picture').text === '![[A.png|120]]' && near(image().getBoundingClientRect().width / image().getBoundingClientRect().height, 1, .02), 'An edge did not scale a picture 1:1');
    const pictureAt = find('picture'), arrowAt = find('pointer').nodes[1];
    assert(near(arrowAt.y, pictureAt.y + boxOf('picture').height / 2, 1), 'An arrow did not follow a resized picture');
    await key('z', { ctrlKey: true });
    assert(find('picture').text === '![[A.png]]' && near(boxOf('picture').width, small.width, 1), 'One undo did not restore a picture');
    await wait();
    await pull(-1, -1, -40, -40);
    assert(find('picture').text === '![[A.png|100]]' && near(find('picture').x, 203, 1), 'A corner did not keep the opposite corner of a picture');

    session.replace([{ id: 'words', type: 'text', color: 'ink', size: 20, x: 200, y: 120, text: 'Several words that will wrap when this box gets narrow' }]);
    await settle();
    await click([220, 132]);
    assert(count8() === 6, 'Text should have side and corner handles');
    await pull(1, 0, 180 - boxOf('words').width, 0);
    const narrow = boxOf('words'), rows = Math.round(narrow.height / 27);
    assert(find('words').size === 20 && near(narrow.width, 180, 1) && rows > 1, 'A side did not rewrap text');
    const divs = [...target.querySelectorAll('[data-board-text="words"] > div')];
    assert(divs.length === rows && divs.every(row => row.scrollWidth <= row.clientWidth + 1), 'A row of wrapped text overflows its box');
    await pull(1, 1, 180, narrow.height);
    assert(near(find('words').size, 40, 1) && near(find('words').width, 360, 2) && Math.round(boxOf('words').height / 54) === rows, 'A corner did not scale wrapped text');
    const kept = session.items;
    await pull(1, 0, -100, 0, { ctrlKey: true }, false);
    await key('Escape');
    pointer('pointerup', [10, 10]); await settle();
    assert(session.items === kept && near(boxOf('words').width, 360, 2), 'Escape did not abandon a resize');
    await key('Escape');
    await click([220, 140]); await click([220, 140]);
    await settle();
    const typing = target.querySelector('.board-input.editing');
    assert(typing && near(typing.getBoundingClientRect().width / session.view.zoom, 360, 2) && Math.round(typing.getBoundingClientRect().height / session.view.zoom / 54) === rows, 'The text input wraps differently');
    await key('Escape');

    session.replace([{ id: 'note', type: 'text', color: 'ink', size: 20, x: 200, y: 120, text: '![[Plan]]' }]);
    for (let i = 0; i < 80 && !target.querySelector('.wb-note-embed .cm-line'); i++) await settle();
    await wait();
    await click([215, 135]);
    assert(count8() === 8, 'A selected note has no handles');
    const card = boxOf('note');
    await pull(1, 1, 80, 60 - card.height + 40);
    const noteBox = target.querySelector('.wb-note-embed');
    assert(near(find('note').width, card.width + 80, 2) && near(find('note').height, 100, 2) && near(boxOf('note').height, 100, 2), 'A note did not stretch');
    assert(noteBox.scrollHeight > noteBox.clientHeight + 5 && noteBox.getBoundingClientRect().bottom <= target.querySelector('.board-embed').getBoundingClientRect().bottom + 1, 'A short note does not scroll inside its box');
    const panned = session.view.y;
    noteBox.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }));
    assert(session.view.y === panned, 'Scrolling a note panned the board');
    await wait();
    const reread = readBoard(writeBoard(session.items, undefined, session.previews));
    assert(near(reread[0].width, find('note').width) && near(reread[0].height, find('note').height), 'A stretched note did not survive saving');

    session.replace([{ id: 'picture', type: 'text', color: 'ink', size: 20, x: 200, y: 200, text: '![[A.png|100]]' }, { id: 'square', type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 340, y: 200, width: 100, height: 100 }]);
    await settle(); await wait();
    await drag([170, 170], [480, 340], { ctrlKey: true });
    await pull(1, 0, 240, 0);
    const square = find('square');
    assert(find('picture').text === '![[A.png|200]]' && near(square.width, 200, 1) && near(square.height, 200, 1), 'A group with a picture did not scale 1:1');
    // Rotating: the handle turns an item, keeps to steps, and is one undo step.
    session.replace([{ id: 'square', type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x: 300, y: 250, width: 200, height: 100 },
      { id: 'words', type: 'text', color: 'ink', size: 20, x: 600, y: 300, text: 'Some words' }]);
    await key('Escape'); await wait();
    const knob = () => { const [, x, y] = /translate\(([-\d.]+)[ ,]+([-\d.]+)/.exec(target.querySelector('.rotate').getAttribute('transform')).map(Number), { view } = session; return [x / view.zoom + view.x, y / view.zoom + view.y]; };
    await click([300, 300]);
    const grip = knob();
    assert(near(grip[0], 400, 1) && grip[1] < 240, 'The rotate handle is not above the top edge');
    await drag(grip, [500, 302], { ctrlKey: true }, false);
    assert(target.querySelector('.angle')?.textContent.endsWith('°'), 'No angle is shown while turning');
    pointer('pointerup', [500, 302], { ctrlKey: true }); await settle();
    assert(near(find('square').rotation, 91, 1.5) && find('square').x === 300, 'A shape did not turn about its middle');
    await key('z', { ctrlKey: true });
    assert(!find('square').rotation, 'One undo did not undo a rotation');
    await wait();
    await drag(knob(), [452, 215], { shiftKey: true });
    assert(find('square').rotation % 15 === 0 && find('square').rotation > 0, 'Shift did not keep to steps');
    await wait();
    const turnedBox = target.querySelector('.outline').getBoundingClientRect();
    assert(turnedBox.height > 110, 'The outline did not turn');
    await wait(); await click(knob()); await click(knob());
    assert(!find('square').rotation, 'Double-clicking the rotate handle did not straighten the shape');
    await key('Escape'); await wait();
    await drag([260, 220], [760, 400], { ctrlKey: true });
    await drag(knob(), [knob()[0] + 300, knob()[1] + 100], { ctrlKey: true });
    assert(find('square').rotation && near(find('square').rotation, find('words').rotation, .01), 'A group did not turn together');

    // The eraser takes text and embeds whole, but ink before the text under it.
    session.replace([bar('over', { x: 200, y: 212 }, { x: 420, y: 212 }), { id: 'words', type: 'text', color: 'ink', size: 20, x: 200, y: 200, text: 'Words under a line' },
      { id: 'note', type: 'text', color: 'ink', size: 20, x: 200, y: 320, text: '![[Plan]]' }]);
    await wait(); await wait(); await press('Erase');
    pointer('pointermove', [600, 500], { buttons: 0 }); await settle();
    const ring = target.querySelector('.ring');
    assert(!ring.hidden && near(ring.getBoundingClientRect().width, 20) && getComputedStyle(board).cursor === 'none', 'The eraser has no ring');
    await click([250, 212]);
    assert(!find('over') && find('words'), 'Erasing ink took the text under it');
    await drag([250, 212], [252, 212], {}, false);
    assert(target.querySelector('.board-text.erased'), 'Text to erase was not faded');
    pointer('pointerup', [252, 212]); await settle();
    await click([230, 335]);
    assert(!session.items.length, 'The eraser left text or an embed');
    await key('z', { ctrlKey: true });
    assert(find('note'), 'Undo did not restore an embed');
    await press('Pen'); await press('Thickness'); await press('24 px');
    pointer('pointermove', [600, 500], { buttons: 0 }); await settle();
    assert(near(ring.getBoundingClientRect().width, 24 * session.view.zoom), 'The ring does not match the thickness');
    await drag([300, 500], [700, 560], {}, false);
    const size = ring.getBoundingClientRect().width;
    assert(size < 23 * session.view.zoom, `The ring ignored the speed of the pen at ${size}`);
    pointer('pointerup', [700, 560]); await settle();
    assert(near(ring.getBoundingClientRect().width, 24 * session.view.zoom), 'The ring did not go back to the chosen thickness');
    return { resizes: true, rotates: true, erasesAnything: true, blendsPictures: true, drawsStraight: true, snaps: true, shapes: true, arrowsAttachAndFollow: true, editsNodes: true };
  } finally { if (!globalThis.keepBoard) await unmount(app); localStorage.removeItem('writeback.board'); }
})
