import { inkPatterns, setPattern, shapeKinds, type BoardItem, type BoardLine, type BoardShape, type LineRoute, type ShapeKind } from './board';

export type BoardMenuItem = { label: string; run: () => void; danger?: boolean };
/** Nothing stands for a separator. */
export type BoardMenu = (BoardMenuItem | null)[];
export type SelectionActions = {
  change(edit: (item: BoardItem) => BoardItem): void;
  only(type: BoardItem['type']): void;
  cut(): void;
  copy(): void;
  duplicate(): void;
  order(front: boolean): void;
  remove(): void;
};

export const isArrow = (line: BoardLine) => line.head || line.tail;
export const shapeLabels: Record<ShapeKind, string> = { rectangle: 'Rectangle', rounded: 'Rounded rectangle', ellipse: 'Ellipse', diamond: 'Diamond', triangle: 'Triangle' };
const routes: Record<LineRoute, string> = { straight: 'Make straight', elbow: 'Make elbow', curve: 'Make curved' };
const kinds = { line: ['line', 'lines'], shape: ['shape', 'shapes'], stroke: ['drawing', 'drawings'], text: ['text box', 'text boxes'] } as const;

/** Join groups with separators, leaving out empty ones. */
export function menuGroups(...groups: (BoardMenuItem | false | undefined)[][]): BoardMenu {
  return groups.map(group => group.filter(item => !!item)).filter(group => group.length).flatMap((group, i) => i ? [null, ...group] : group);
}

function lineItems(lines: readonly BoardLine[], change: SelectionActions['change']): BoardMenuItem[][] {
  const edit = (patch: (line: BoardLine) => Partial<BoardLine>) => change(item => item.type === 'line' ? { ...item, ...patch(item) } : item);
  const end = (name: 'tail' | 'head', place: string): BoardMenuItem => {
    const on = lines.every(line => line[name]);
    return { label: `${on ? 'Remove' : 'Add'} arrow at ${place}`, run: () => edit(() => ({ [name]: !on })) };
  };
  return [
    [end('tail', 'start'), end('head', 'end'),
      ...(lines.some(line => line.head !== line.tail) ? [{ label: 'Reverse arrow', run: () => edit(line => ({ head: line.tail, tail: line.head })) }] : [])],
    [...(Object.keys(routes) as LineRoute[]).filter(route => lines.some(line => line.route !== route)).map(route => ({ label: routes[route], run: () => edit(() => ({ route })) })),
      ...(lines.some(line => line.from || line.to) ? [{ label: 'Detach ends', run: () => change(item => {
        if (item.type !== 'line') return item;
        const { from, to, ...loose } = item;
        return loose;
      }) }] : [])],
  ];
}

function shapeItems(shapes: readonly BoardShape[], change: SelectionActions['change']): BoardMenuItem[][] {
  const edit = (patch: Partial<BoardShape>) => change(item => item.type === 'shape' ? { ...item, ...patch } : item);
  const filled = shapes.every(shape => shape.filled);
  return [
    [{ label: filled ? 'Remove fill' : 'Fill', run: () => edit({ filled: !filled }) }],
    shapeKinds.filter(kind => shapes.some(shape => shape.kind !== kind)).map(kind => ({ label: `Change to ${shapeLabels[kind].toLowerCase()}`, run: () => edit({ kind }) })),
  ];
}

/** Actions for a selection: those of its kind, or ways to narrow a mixed one, then those for anything. */
export function selectionMenu(items: readonly BoardItem[], actions: SelectionActions, extra: (BoardMenuItem | false | undefined)[] = []): BoardMenu {
  const types = [...new Set(items.map(item => item.type))];
  const count = items.length > 1 ? ` ${items.length} ${types.length > 1 ? 'items' : kinds[types[0]][1]}` : '';
  const own = types.length > 1 ? [types.map(type => {
    const matching = items.filter(item => item.type === type).length;
    return { label: `Select only ${matching} ${kinds[type][matching > 1 ? 1 : 0]}`, run: () => actions.only(type) };
  })] : types[0] === 'line' ? lineItems(items as BoardLine[], actions.change) : types[0] === 'shape' ? shapeItems(items as BoardShape[], actions.change) : [];
  const patterns = items.some(item => item.type === 'text') ? [] : inkPatterns.filter(pattern => items.some(item => item.type !== 'text' && (item.pattern ?? 'solid') !== pattern));
  return menuGroups(extra, ...own, patterns.map(pattern => ({ label: `Make ${pattern}`, run: () => actions.change(item => setPattern(item, pattern)) })), [
    { label: `Cut${count}`, run: actions.cut },
    { label: `Copy${count}`, run: actions.copy },
    { label: `Duplicate${count}`, run: actions.duplicate },
    { label: 'Bring to front', run: () => actions.order(true) },
    { label: 'Send to back', run: () => actions.order(false) },
  ], [{ label: `Delete${count}`, run: actions.remove, danger: true }]);
}
