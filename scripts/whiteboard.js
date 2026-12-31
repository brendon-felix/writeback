// With Vite running: swift scripts/webkit-smoke.swift scripts/whiteboard.js
// Only what needs a real browser: input, layout and painting. Geometry, saving and menus have unit tests.
// Each part sets up its own board. Wait with `until`, not a fixed time, and click new places so clicks don't pair up.
async (page) => page.evaluate(async () => {
  const { mount, unmount } = await import('/scripts/editor-smoke.ts');
  const { default: BoardEditor } = await import('/src/BoardEditor.svelte');
  const { newEditorState } = await import('/src/editor.ts');
  const { BoardSession } = await import('/src/board-session.svelte.ts');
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
  const settle = () => new Promise(resolve => setTimeout(resolve));
  const until = async (test, message) => {
    for (let i = 0; i < 100; i++) { const result = test(); if (result) return result; await new Promise(resolve => setTimeout(resolve, 10)); }
    throw new Error(message);
  };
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
    (board.contains(under) ? under : board).dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 77, pointerType: 'mouse', button: 0, buttons: 1, ...point, ...keys }));
  };
  const drag = async (from, to, keys, release = true) => {
    pointer('pointerdown', from, keys?.shiftKey ? { ...keys, shiftKey: false } : keys);
    for (let i = 1; i <= 4; i++) pointer('pointermove', [from[0] + (to[0] - from[0]) * i / 4, from[1] + (to[1] - from[1]) * i / 4], keys);
    if (release) pointer('pointerup', to, keys);
    await settle();
  };
  const click = async at => { pointer('pointerdown', at); pointer('pointerup', at); await settle(); };
  const press = async name => { target.querySelector(`.board-tools [aria-label="${name}"]`).click(); await settle(); };
  /** Drag the thickness slider through some of its steps. */
  const slide = async (...steps) => {
    const slider = target.querySelector('.popover [aria-label="Thickness"]');
    slider.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    for (const step of steps) { slider.value = step; slider.dispatchEvent(new Event('input', { bubbles: true })); await settle(); }
    slider.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); await settle();
  };
  const key = async (name, keys = {}) => {
    target.querySelector('.board-input .cm-content').dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...keys }));
    await settle();
  };
  const last = () => session.items.at(-1);
  const load = async (...items) => { await key('Escape'); session.replace(items); await press('Select'); };
  const shape = (id, x, y, width, height) => ({ id, type: 'shape', kind: 'rectangle', color: 'ink', size: 4, filled: false, x, y, width, height });
  const line = (id, a, b, head = false) => ({ id, type: 'line', route: 'straight', color: 'ink', size: 4, nodes: [a, b].map(([x, y]) => ({ x, y })), tail: false, head });
  const text = (id, x, y, text) => ({ id, type: 'text', color: 'ink', size: 20, x, y, text });
  const type = async words => { document.execCommand('insertText', false, words); await settle(); };
  const undo = () => key('z', { ctrlKey: true });
  /** A resize handle, from -1 to 1 across and down the selection. */
  const handle = (x, y) => {
    const nodes = [...target.querySelectorAll('rect.handle')].map(spotOf);
    const [left, right, top, bottom] = [0, 1].flatMap(axis => [Math.min(...nodes.map(node => node[axis])), Math.max(...nodes.map(node => node[axis]))]);
    const away = node => Math.hypot(node[0] - (left + (right - left) * (x + 1) / 2), node[1] - (top + (bottom - top) * (y + 1) / 2));
    const found = nodes.sort((a, b) => away(a) - away(b))[0];
    assert(found && away(found) < 7, `There is no handle at ${x},${y}`);
    return found;
  };
  const pull = async (x, y, dx, dy) => { const from = handle(x, y); await drag(from, [from[0] + dx, from[1] + dy]); };
  const sizeOf = id => target.querySelector(`[data-board-text="${id}"]`).getBoundingClientRect();
  // A real mouse over the window would join in with the drags.
  const real = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerleave', 'wheel'];
  const ignore = event => { if (event.isTrusted) event.stopImmediatePropagation(); };
  for (const name of real) window.addEventListener(name, ignore, true);
  const find = id => session.items.find(item => item.id === id);
  try {
    // The toolbar and shortcuts choose what is drawn, and drawing snaps to the grid.
    await press('Pen'); await press('Colour and stroke'); await slide(3); await press('Red');
    await drag([40, 40], [140, 60]);
    assert(last().type === 'stroke' && last().size === 8 && last().color === 'red', 'A stroke ignored the colour or thickness');
    await key("'", { code: 'Quote', ctrlKey: true }); await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });
    assert(target.querySelector('svg.grid path'), 'The grid did not appear');
    await key('r', { code: 'KeyR' });
    await drag([281, 79], [402, 161]);
    assert(last().type === 'shape' && last().x === 270 && last().y === 81 && last().width === 135 && last().height === 81, 'A rectangle did not snap');
    await key("'", { code: 'Quote', ctrlKey: true }); await key("'", { code: 'Quote', ctrlKey: true, shiftKey: true });

    // Arrows attach, and follow what is moved or resized, in one undo step.
    await load(shape('left', 200, 100, 100, 80), shape('right', 500, 100, 100, 80));
    await key('a', { code: 'KeyA' });
    await drag([298, 141], [502, 141]);
    const arrow = last().id;
    assert(find(arrow).head && find(arrow).from?.id === 'left' && find(arrow).to?.id === 'right', 'An arrow did not attach at both ends');
    await press('Select');
    const end = find(arrow).nodes.at(-1).y;
    await drag([550, 100], [550, 160]);
    assert(near(find('right').y, 160) && near(find(arrow).nodes.at(-1).y, end + 60), 'An arrow did not follow a moved shape');
    await click([250, 100]); await pull(1, 0, 40, 0);
    assert(near(find('left').width, 140) && near(find(arrow).nodes[0].x, 340), 'An arrow did not follow a resized edge');
    await undo();
    assert(find('left').width === 100 && near(find(arrow).nodes[0].x, 300), 'One undo did not restore a shape and its arrow');

    // While a line is being attached, its target shows its edges and anchors.
    await load(shape('left', 200, 100, 100, 80), shape('right', 500, 100, 100, 80));
    await key('a', { code: 'KeyA' });
    await drag([298, 141], [505, 125], {}, false);
    assert(target.querySelectorAll('.attaching').length === 1 && target.querySelectorAll('.anchor').length === 4 && target.querySelector('.attach'), 'The target of a line did not show its anchors');
    pointer('pointerup', [505, 125]); await settle();
    assert(!target.querySelector('.attaching, .anchor, .attach'), 'Anchors stayed after a line was drawn');
    await press('Select');

    // Moving and resizing line up with other items and show where, unless the snapping key is held.
    await load(shape('still', 200, 100, 100, 80), shape('mover', 500, 300, 60, 50));
    await drag([500, 325], [304, 325], {}, false);
    assert(target.querySelectorAll('.guide').length === 1 && target.querySelectorAll('.aligned').length === 1, 'No guide was shown');
    pointer('pointerup', [304, 325]); await settle();
    assert(find('mover').x === 300 && !target.querySelector('.guide, .aligned'), 'A moved shape did not line up');
    await undo(); await drag([500, 325], [304, 325], { ctrlKey: true });
    assert(find('mover').x === 304, 'The snapping key did not turn guides off');
    await load(shape('still', 200, 100, 100, 80), shape('mover', 220, 300, 60, 50));
    await click([220, 325]); await pull(1, 0, 17, 0);
    assert(find('mover').width === 80, 'A resized edge did not line up');

    // Dragging a middle adds a node, and Delete takes only that.
    await load(line('bent', [200, 200], [400, 200]));
    await click([260, 200]);
    await drag(spotOf(target.querySelector('.handle.middle')), [300, 300]);
    assert(find('bent').nodes.length === 3 && near(find('bent').nodes[1].y, 300), 'Dragging a middle did not add a node');
    await key('Delete');
    assert(find('bent')?.nodes.length === 2, 'Delete did not remove just the node');

    // Text takes letters that are otherwise shortcuts, and is one undo step.
    await load();
    await key('t', { code: 'KeyT' }); await click([600, 250]);
    await until(() => target.querySelector('.board-input:not(.idle)'), 'The text tool did not show a caret');
    await type('erase'); await key('p', { code: 'KeyP' });
    assert(last().text === 'erase' && !target.querySelector('[aria-label="Pen"][aria-pressed="true"]'), 'A shortcut ran while typing');
    await key('Escape'); await undo();
    assert(!session.items.length, 'Text was not one undo step');

    // Brackets pair as in a note, from the first character of a new text on.
    await load();
    await key('t', { code: 'KeyT' }); await click([600, 350]);
    await until(() => target.querySelector('.board-input:not(.idle)'), 'The text tool did not show a caret');
    await type('('); await type('a'); await type(')'); await type('b');
    assert(last()?.text === '(a)b', 'A bracket did not pair or step past its closer');
    await key('Escape'); await undo();
    assert(!session.items.length, 'Paired text was not one undo step');

    // Copies paste beside the original and then clear of each other, keeping their lines, and text pastes elsewhere as text.
    const clip = async (type, clipboardData) => {
      const event = new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true });
      if (type === 'paste') app.paste(event); else target.querySelector('.board-input .cm-content').dispatchEvent(event);
      await settle();
      return event;
    };
    await load(shape('left', 200, 100, 100, 80), text('words', 400, 100, 'Words'), { ...line('join', [300, 140], [400, 114], true), from: { id: 'left', side: 'right', at: .5 }, to: { id: 'words', side: 'left', at: .5 } });
    const copied = new DataTransfer();
    await clip('copy', copied);
    assert(!copied.types.length, 'Copying nothing changed the clipboard');
    await key('a', { ctrlKey: true });
    assert((await clip('beforecopy', new DataTransfer())).defaultPrevented, 'WebKit would not offer to copy items');
    await clip('copy', copied);
    assert(copied.getData('text/plain') === 'Words', 'Copied items had no text for other apps');
    await clip('paste', copied); await clip('paste', copied);
    const [, , , first, , joined, second] = session.items;
    assert(session.items.length === 9 && near(first.x, 224) && near(first.y, 124) && near(second.x, 248) && joined.from.id === first.id, 'Pasted items were misplaced or lost their lines');
    assert(target.querySelectorAll('.board-text.chosen').length === 1, 'Only the newest paste should be selected');
    await undo();
    assert(session.items.length === 6, 'A paste was not one undo step');
    await load(shape('left', 200, 100, 100, 80));
    await click([200, 140]);
    const moved = new DataTransfer();
    await clip('cut', moved);
    assert(!session.items.length, 'Cutting left the item');
    await clip('paste', moved);
    assert(session.items.length === 1 && near(last().x, 200) && last().id !== 'left', 'Cut items did not return to their place');

    // Pressing a tool's key twice, or double-clicking its button, keeps it on until Escape.
    const using = name => target.querySelector(`.board-tools [aria-label="${name}"]`).getAttribute('aria-pressed') === 'true';
    await load();
    await key('r', { code: 'KeyR' }); await key('r', { code: 'KeyR', repeat: true });
    assert(using('Shape') && !target.querySelector('.lock'), 'Holding a key kept its tool on');
    await drag([200, 100], [260, 150]);
    assert(using('Select') && target.querySelector('rect.handle'), 'A tool used once stayed on');
    await key('r', { code: 'KeyR' }); await key('r', { code: 'KeyR' });
    await drag([300, 100], [360, 150]); await drag([400, 230], [470, 290]);
    assert(session.items.length === 3 && using('Shape') && target.querySelector('.lock') && !target.querySelector('rect.handle'), 'A tool did not stay on');
    await key('Escape');
    assert(using('Select') && !target.querySelector('.lock'), 'Escape did not end a kept tool');
    await load();
    await press('Text'); await press('Text');
    target.querySelector('[aria-label="Text"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await settle();
    await click([300, 200]); await type('one'); await click([500, 300]);
    assert(session.items.length === 1 && using('Text') && target.querySelector('.board-input.idle'), 'A click away did not just finish the text');
    await click([500, 300]); await type('two');
    assert(session.items.length === 2 && last().text === 'two', 'The next click did not place more text');
    await key('Escape');
    assert(using('Select'), 'Escape did not end the kept text tool');
    await press('Line or arrow'); await press('Line or arrow');
    target.querySelector('[aria-label="Line or arrow"]').dispatchEvent(new MouseEvent('dblclick', { bubbles: true })); await settle();
    assert(target.querySelector('.lock') && !target.querySelector('.popover'), 'Double-clicking left the menu open');
    await press('Pen');
    assert(!target.querySelector('.lock'), 'Another tool did not end a kept one');
    await press('Select');

    // Wrapped text takes the same rows on the board and in the input, and scales from a corner.
    await load(text('words', 200, 120, 'Several words that will wrap when this box gets narrow'));
    await click([220, 132]); await pull(1, 0, 180 - sizeOf('words').width, 0);
    const rows = Math.round(sizeOf('words').height / 27);
    assert(find('words').size === 20 && rows > 1 && target.querySelectorAll('[data-board-text="words"] > div').length === rows, 'A side did not rewrap text');
    await pull(1, 1, 180, sizeOf('words').height);
    assert(near(find('words').size, 40, 1) && Math.round(sizeOf('words').height / 54) === rows, 'A corner did not scale wrapped text');
    await key('Escape'); await click([240, 150]); await click([240, 150]);
    const typing = await until(() => target.querySelector('.board-input.editing'), 'A double-click did not edit text');
    await until(() => Math.round(typing.getBoundingClientRect().height / 54) === rows, 'The text input wraps differently');

    // A group changes together, from the toolbar menu or the context menu.
    await load(line('one', [100, 100], [300, 100], true), line('two', [100, 200], [300, 200]));
    await drag([60, 60], [340, 240]);
    const end2 = () => target.querySelector('.popover [aria-label="Arrow at end"]')?.getAttribute('aria-pressed');
    assert(end2() === 'mixed', 'Selecting lines did not open their menu');
    await press('Arrow at end');
    assert(find('one').head && find('two').head && end2() === 'true', 'A mixed group did not turn on together');
    pointer('contextmenu', [200, 100], { button: 2 }); await settle();
    shownMenu.find(item => item?.label === 'Remove arrow at end').run(); await settle();
    assert(!find('one').head && !find('two').head, 'The context menu did not change the group');

    // The style menu changes everything selected, stays open, and applies to what is drawn next.
    const both = (name, value) => find('one')[name] === value && find('two')[name] === value;
    await press('Colour and stroke'); await press('Dashed');
    assert(both('pattern', 'dashed') && target.querySelector('.popover [aria-label="Dashed"][aria-pressed="true"]'), 'Lines did not become dashed');
    await undo();
    assert(both('pattern', undefined), 'One undo did not make lines solid');
    await slide(4, 5, 6);
    assert(both('size', 40), 'The slider did not change the selection');
    await undo();
    assert(both('size', 4), 'One undo did not take back a whole drag of the slider');
    await slide(6); await press('Reset thickness');
    assert(both('size', 4), 'The thickness label did not reset the selection');
    await undo();
    assert(both('size', 40), 'Resetting the thickness was not one undo step');
    await slide(6);
    await press('Pen'); await drag([100, 400], [300, 420]);
    assert(last().type === 'stroke' && last().pattern === 'dashed' && last().size === 40, 'A new stroke ignored the style menu');
    await press('Colour and stroke'); await press('Solid'); await slide(2); await press('Black'); await undo(); await press('Select');

    // Escape abandons a drag, and undo waits for one to end.
    const kept = session.items;
    await drag([200, 100], [240, 140], {}, false);
    await undo(); await key('Escape');
    pointer('pointerup', [240, 140]); await settle();
    assert(session.items === kept, 'Escape or undo during a drag changed the board');

    // The handle turns a shape about its middle, in one undo step.
    await load(shape('square', 300, 250, 200, 100));
    await click([320, 250]);
    const [, x, y] = /translate\(([-\d.]+)[ ,]+([-\d.]+)/.exec(target.querySelector('.rotate').getAttribute('transform')).map(Number);
    await drag([x, y], [500, 302], {}, false);
    assert(target.querySelector('.angle')?.textContent.endsWith('°'), 'No angle is shown while turning');
    pointer('pointerup', [500, 302]); await settle();
    assert(near(find('square').rotation, 91, 1.5) && find('square').x === 300, 'A shape did not turn about its middle');
    assert(target.querySelector('.outline').getBoundingClientRect().height > 190, 'The outline did not turn');
    await undo();
    assert(!find('square').rotation, 'One undo did not undo a rotation');

    // The eraser shows its reach and what will go, trims at crossings, and takes ink before the text under it.
    await load(line('across', [200, 200], [400, 200]), line('down', [300, 100], [300, 300]), line('over', [500, 212], [700, 212]), text('under', 500, 200, 'Words under a line'));
    await press('Erase');
    await drag([350, 180], [350, 220], {}, false);
    assert(near(target.querySelector('.ring:not([hidden])')?.getBoundingClientRect().width, 16 + JSON.parse(localStorage.getItem('writeback.board')).size) && target.querySelectorAll('g.erased path').length === 1, 'The ring or the part to erase was not shown');
    pointer('pointerup', [350, 220]); await settle();
    assert(near(find('across').nodes[1].x, 300) && find('down').nodes[1].y === 300, 'The eraser did not trim a line at its crossing');
    await click([550, 212]);
    assert(!find('over') && find('under'), 'Erasing ink took the text under it');
    await click([580, 212]);
    assert(!find('under'), 'The eraser left text');

    // Pictures blend into the paper and scale in proportion. Notes stretch, and scroll without panning the board.
    await load(text('picture', 200, 100, '![[A.png]]'), text('note', 500, 100, '![[Plan]]'));
    const image = await until(() => target.querySelector('.board-embed .wb-image img[data-image-background]'), 'The picture did not load');
    await until(() => target.querySelector('.wb-note-embed .cm-line'), 'The note did not load');
    const look = getComputedStyle(image);
    assert(look.mixBlendMode === (dark ? 'screen' : 'multiply') && look.filter !== 'none', 'A picture did not blend into the board');
    await click([230, 130]);
    await until(() => target.querySelectorAll('rect.handle').length === 8, 'A selected picture has no handles');
    await pull(1, 0, 60, 0);
    assert(find('picture').text === '![[A.png|120]]' && near(image.getBoundingClientRect().width / image.getBoundingClientRect().height, 1, .02), 'An edge did not scale a picture 1:1');
    await click([515, 115]);
    await pull(1, 1, 80, 100 - sizeOf('note').height);
    const note = target.querySelector('.wb-note-embed');
    assert(near(find('note').height, 100, 2) && near(sizeOf('note').height, 100, 2) && note.scrollHeight > note.clientHeight + 5, 'A note did not shrink to a scrolling box');
    const { view } = session;
    note.dispatchEvent(new WheelEvent('wheel', { deltaY: 40, bubbles: true, cancelable: true }));
    assert(session.view === view, 'Scrolling a note panned the board');
    return 'passed';
  } finally {
    for (const name of real) window.removeEventListener(name, ignore, true);
    await unmount(app); localStorage.removeItem('writeback.board');
  }
})
