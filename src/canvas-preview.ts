const ns = 'http://www.w3.org/2000/svg';
const colors = ['#d56560', '#d99961', '#b5a045', '#69aa79', '#62abb6', '#a28bc7'];
const color = (value: unknown) => typeof value === 'string' && /^#[\da-f]{6}$/i.test(value) ? value : typeof value === 'string' && /^[1-6]$/.test(value) ? colors[Number(value) - 1] : 'currentColor';
const object = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const dimension = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= 1_000_000;
type Box = { x: number; y: number; width: number; height: number; type: string; color: string };

export function canvasPreview(doc: Document, bytes: ArrayBuffer): HTMLElement {
  const data = object(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (!data || (data.nodes !== undefined && !Array.isArray(data.nodes)) || (data.edges !== undefined && !Array.isArray(data.edges))) throw new Error('Invalid JSON Canvas.');
  const nodes: unknown[] = data.nodes as unknown[] ?? [];
  const edges: unknown[] = data.edges as unknown[] ?? [];
  if (nodes.length > 1000 || edges.length > 2000) throw new Error('Canvas exceeds the preview limit.');
  const host = doc.createElement('div');
  if (!nodes.length) { host.textContent = 'Empty canvas.'; return host; }
  const boxes = new Map<string, Box>();
  for (const raw of nodes) {
    const node = object(raw);
    if (!node) throw new Error('Invalid canvas node.');
    const { id, type, x, y, width, height } = node;
    if (typeof id !== 'string' || !id || boxes.has(id) || typeof type !== 'string' || !['group', 'file', 'link', 'text'].includes(type)
        || !dimension(x) || !dimension(y) || !dimension(width) || !dimension(height) || width < 1 || height < 1) throw new Error('Invalid canvas node.');
    boxes.set(id, { type, x, y, width, height, color: color(node.color) });
  }
  const all = [...boxes.values()];
  const x = Math.min(...all.map(b => b.x)), y = Math.min(...all.map(b => b.y));
  const w = Math.max(...all.map(b => b.x + b.width)) - x, h = Math.max(...all.map(b => b.y + b.height)) - y;
  const svg = doc.createElementNS(ns, 'svg');
  svg.classList.add('wb-canvas-diagram');
  svg.setAttribute('viewBox', `${x - 12} ${y - 12} ${w + 24} ${h + 24}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Canvas with ${nodes.length} nodes and ${edges.length} connections`);
  const draw = (tag: string, attrs: Record<string, string | number>) => {
    const part = doc.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs)) part.setAttribute(key, String(value));
    svg.append(part);
  };
  const rect = (box: Box) => draw('rect', { x: box.x, y: box.y, width: box.width, height: box.height, rx: 5, fill: box.color, 'fill-opacity': box.type === 'group' ? .06 : .23, stroke: box.color, 'vector-effect': 'non-scaling-stroke' });
  const point = (b: Box, side: unknown) => [b.x + b.width * (side === 'left' ? 0 : side === 'right' ? 1 : .5), b.y + b.height * (side === 'top' ? 0 : side === 'bottom' ? 1 : .5)];
  for (const b of all) if (b.type === 'group') rect(b);
  for (const raw of edges) {
    const edge = object(raw);
    const a = typeof edge?.fromNode === 'string' ? boxes.get(edge.fromNode) : undefined;
    const b = typeof edge?.toNode === 'string' ? boxes.get(edge.toNode) : undefined;
    if (!edge || !a || !b) continue;
    const [x1, y1] = point(a, edge.fromSide), [x2, y2] = point(b, edge.toSide);
    draw('line', { x1, y1, x2, y2, stroke: color(edge.color), 'vector-effect': 'non-scaling-stroke' });
  }
  for (const b of all) if (b.type !== 'group') rect(b);
  host.append(svg);
  return host;
}
