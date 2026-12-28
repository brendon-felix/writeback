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
    state: source => newEditorState(source, { anchor: 0, head: 0 }, true, false, { readOnly: true, onUpdate() {}, follow() {}, loadImage: async () => picture }),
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
    await press('Thickness'); await press('8 px');
    await drag([40, 40], [140, 60]);
    assert(last().type === 'stroke' && last().size === 8, 'A stroke ignored the thickness');
    await drag([40, 90], [143, 97], { altKey: true });
    assert(last().type === 'line' && last().nodes.length === 2 && !last().head && near(last().nodes[1].x, 143), 'Alt did not draw a plain straight line');

    // Snapping works without showing the grid, and showing it doesn't turn snapping on.
    await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });
    await drag([43, 121], [143, 137], { altKey: true });
    assert(!target.querySelector('svg.grid') && last().nodes.every(({ x, y }) => x % 20 === 0 && y % 20 === 0), 'A hidden grid did not snap');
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
    assert(last().nodes.every(({ x, y }) => x % 20 === 0 && y % 20 === 0), 'A line did not snap to the grid');
    await press('Grid');
    [...target.querySelectorAll('[role=radio]')].find(node => /45/.test(node.textContent)).click();
    await drag([40, 160], [103, 218], { altKey: true });
    let [a, b] = last().nodes;
    assert(near(b.x - a.x, b.y - a.y) && near(b.x % 20, 0), 'A line did not keep to 45 degrees');
    await drag([43, 183], [104, 197], { altKey: true, ctrlKey: true });
    assert(last().nodes[0].x === 43 && near(last().nodes[1].y, 197), 'The key to ignore snapping did not work');

    // Shapes, equal sides, moving and resizing.
    await press('Shape'); await press('Rectangle');
    await drag([301, 99], [402, 181]);
    const left = last().id;
    assert(last().type === 'shape' && last().x === 300 && last().y === 100 && last().width === 100 && last().height === 80, 'A rectangle did not snap');
    await press('Shape'); await press('Ellipse');
    assert(find(left).kind === 'ellipse', 'The menu did not change the selected shape');
    await press('Rectangle');
    await key('Escape'); await key('Escape');
    await press('Shape'); await press('Ellipse');
    await drag([560, 100], [650, 130], { shiftKey: true });
    const right = last().id;
    assert(last().width === last().height && last().width > 0, 'Shift did not keep the sides equal');

    // Arrows that attach, and follow.
    await press('Arrow'); await press('Curve');
    await drag([403, 141], [558, 146]);
    const arrow = last().id;
    assert(last().type === 'line' && last().from?.id === left && last().to?.id === right && last().from.side === 'right' && last().to.side === 'left' && last().head, 'An arrow did not attach at both ends');
    const end = find(arrow).nodes.at(-1);
    await press('Select');
    await drag([560 + find(right).width / 2, 100], [560 + find(right).width / 2, 200]);
    assert(find(right).y === 200 && near(find(arrow).nodes.at(-1).y, end.y + 100), 'The arrow did not follow the moved ellipse');
    await click([350, 100]);
    assert(target.querySelectorAll('.handle').length === 8, 'A selected shape has no resize handles');
    await drag([406, 140], [446, 140]);
    assert(find(left).width === 140 && near(find(arrow).nodes[0].x, 440), 'The arrow did not follow the resized edge');
    await key('z', { ctrlKey: true });
    assert(find(left).width === 100 && near(find(arrow).nodes[0].x, 400), 'One undo did not restore the shape and its arrow');

    // Editing nodes: slide an attached end, add one, remove it, let go of an end.
    await press('Select');
    const middle = () => { const node = target.querySelector('.handle.middle'); return [Number(node.getAttribute('cx')), Number(node.getAttribute('cy'))]; };
    const from = find(arrow).nodes[0], to = find(arrow).nodes.at(-1);
    await click([(from.x + to.x) / 2, (from.y + to.y) / 2]);
    assert(target.querySelector('.handle.middle'), 'A selected arrow has no node handles');
    await drag([from.x, from.y], [402, 118]);
    assert(find(arrow).from?.side === 'right' && find(arrow).from.at < .4 && find(arrow).nodes[0].x === 400, 'An attached end did not slide along the edge');
    await drag(middle(), [480, 320]);
    assert(find(arrow).nodes.length === 3 && find(arrow).nodes[1].x === 480 && find(arrow).nodes[1].y === 320, 'Dragging a middle did not add a node');
    await click([480, 320]); await key('Delete');
    assert(find(arrow)?.nodes.length === 2, 'Delete did not remove just the active node');
    const loose = find(arrow).nodes.at(-1);
    await drag([loose.x, loose.y], [500, 400]);
    assert(!find(arrow).to && find(arrow).from, 'Dragging an end away did not detach it');
    await press('Elbow');
    assert(find(arrow).route === 'elbow' && find(arrow).from, 'Changing the route lost the selection or the attachment');

    // Shortcuts start something new without touching the selection, and leave text being edited alone.
    const alt = (code, name) => key(name, { code, altKey: true });
    const isOn = name => target.querySelector(`.board-tools [aria-label="${name}"]`).getAttribute('aria-pressed') === 'true';
    await press('Select');
    await click([find(right).x + find(right).width / 2, find(right).y]);
    await alt('KeyR', 'r');
    assert(isOn('Shape') && find(right).kind === 'ellipse', 'The rectangle shortcut changed the selected ellipse');
    for (const [code, name] of [['KeyV', 'Select'], ['KeyX', 'Erase'], ['KeyL', 'Line'], ['KeyA', 'Arrow'], ['KeyD', 'Draw']]) {
      await alt(code, code.at(-1).toLowerCase());
      assert(isOn(name), `${code} did not choose ${name}`);
    }
    await alt('BracketRight', ']');
    assert(JSON.parse(localStorage.getItem('writeback.board')).size === 14, 'The thickness shortcut did not work');
    await alt('BracketLeft', '[');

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
    const expanded = name => target.querySelector(`.board-tools [aria-label="${name}"]`).getAttribute('aria-expanded') === 'true';
    if (find('one').head) await press('Arrow at end');
    if (find('one').tail) await press('Arrow at start');
    assert(expanded('Line') && !expanded('Arrow'), 'Removing both arrows did not make plain lines');
    await press('Arrow at end');
    assert(expanded('Arrow') && !expanded('Line'), 'Adding an arrow did not make arrows');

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
    await press('Draw'); await press('Colour'); await press('Black');

    // Tooltips name a control and its keys.
    const erase = target.querySelector('[aria-label="Erase"]');
    erase.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    await new Promise(resolve => setTimeout(resolve, 550));
    const label = target.querySelector('.board-tip'), box = label?.getBoundingClientRect();
    assert(label?.textContent === 'EraseAlt X' && box.bottom < erase.getBoundingClientRect().top && box.left >= 0, 'The tooltip is missing or misplaced');
    erase.closest('.board-tools').dispatchEvent(new PointerEvent('pointerleave'));
    assert(!target.querySelector('.board-tip'), 'The tooltip stayed');

    // Escape also abandons a line started over text, and typing or undo can't disturb a drag.
    session.add({ id: 'label', type: 'text', color: 'ink', size: 20, x: 600, y: 420, text: 'A label' });
    const amount = session.items.length;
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
    await click([350, 100]); await key('Delete');
    assert(!find(left) && find(arrow) && !find(arrow).from, 'Deleting a shape did not free its arrow');
    assert(JSON.stringify(readBoard(writeBoard(session.items)).map(item => item.id)) === JSON.stringify(session.items.map(item => item.id)), 'The board did not survive saving');
    const tip = find(arrow).nodes.at(-1);
    await press('Erase');
    await drag([tip.x - 20, tip.y - 20], [tip.x + 20, tip.y + 20]);
    assert(!find(arrow), 'The eraser missed an arrow');
    assert(JSON.parse(localStorage.getItem('writeback.board')).size === 8, 'Options were not remembered');

    // Pictures blend into the paper, as they do in notes, and arrows follow them when dragged.
    session.replace([{ id: 'picture', type: 'text', color: 'ink', size: 20, x: 200, y: 200, text: '![[A.png]]' },
      { id: 'pointer', type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [{ x: 400, y: 400 }, { x: 200, y: 220 }], tail: false, head: true, to: { id: 'picture', side: 'left', at: .5 } }]);
    await press('Draw');
    const image = () => target.querySelector('.board-embed .wb-image img');
    for (let i = 0; i < 80 && !image()?.dataset.imageBackground; i++) await settle();
    const look = getComputedStyle(image());
    assert(look.mixBlendMode === (dark ? 'screen' : 'multiply') && look.filter !== 'none', 'A picture did not blend into the board');
    await new Promise(resolve => setTimeout(resolve, 450));
    const pin = find('pointer').nodes[1].y;
    const at = screen([230, 230]), hit = document.elementFromPoint(at.clientX, at.clientY);
    const pressed = `${hit?.tagName}.${hit?.className} in ${hit?.closest('[data-board-embed]')?.outerHTML.slice(0, 200)}, ${image()?.complete}, ${JSON.stringify(image()?.getBoundingClientRect())}, zoom ${session.view.zoom}`;
    await drag([230, 230], [270, 290]);
    assert(find('picture').x === 240 && find('picture').y === 260 && near(find('pointer').nodes[1].y, pin + 60), `An arrow did not follow a dragged picture (pressed ${pressed})`);
    return { blendsPictures: true, drawsStraight: true, snaps: true, shapes: true, arrowsAttachAndFollow: true, editsNodes: true };
  } finally { if (!globalThis.keepBoard) await unmount(app); localStorage.removeItem('writeback.board'); }
})
