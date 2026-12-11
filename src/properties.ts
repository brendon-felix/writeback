import { isMap, isNode, isScalar, isSeq, parseDocument } from 'yaml';
import type { Node, Range } from 'yaml';

export const propertyTypes = ['text', 'list', 'number', 'checkbox', 'date', 'datetime', 'tags'] as const;
export type PropertyType = typeof propertyTypes[number];
export type PropertyValue = string | number | boolean | null | (string | number)[];
export type PropertyInput = { name: string; type: PropertyType; value: PropertyValue };
export type Property = PropertyInput & { editable: boolean };
export type PropertyTypes = Readonly<Record<string, PropertyType>>;
type Span = { start: number; close: number; end: number };
type Row = Property & { key: Range; valueRange: Range };
const openingFence = /^\uFEFF?---[\t ]*\r?\n/;
const mappingLead = /^(?:\s*\{|[^\s:#].*?:(?:[\t ]|$))/;
const firstContent = (body: string) => body.split(/\r?\n/).find(line => !/^\s*(?:#.*)?$/.test(line));
const limit = 64_000;

// Cheap boundary scan for editor transactions, independent of YAML decoding.
// A pair of horizontal rules around ordinary Markdown is not frontmatter.
export function propertyBlock(text: string): Span | undefined {
  const head = text.slice(0, limit);
  const opening = openingFence.exec(head);
  if (!opening) return;
  const start = opening[0].length;
  const closeFence = /^(?:---|\.\.\.)[\t ]*(?:\r?\n|$)/gm;
  closeFence.lastIndex = start;
  const close = closeFence.exec(head);
  if (!close || (text.length > head.length && closeFence.lastIndex === head.length && !head.endsWith('\n'))) return;
  const first = firstContent(head.slice(start, close.index));
  if (!first || !mappingLead.test(first)) return;
  return { start, close: close.index, end: closeFence.lastIndex };
}

export function defaultPropertyType(name: string): PropertyType | undefined {
  switch (name.toLowerCase()) {
    case 'tags': return 'tags';
    case 'aliases': case 'cssclasses': return 'list';
  }
}

function dateText(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function dateTimeText(value: string) {
  return /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(value) && dateText(value.slice(0, 10));
}

const oneLine = (value: string) => value.length <= 2048 && !/[\r\n\x00-\x1f]/.test(value);
const numberValue = (value: number) => Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
const simple = (node: unknown) => isScalar(node) && !node.anchor && !node.tag && node.type !== 'BLOCK_FOLDED' && node.type !== 'BLOCK_LITERAL';

function valueOf(node: Node | null): PropertyValue | undefined {
  if (node === null) return null;
  if (simple(node) && isScalar(node)) {
    const value = node.value;
    if (value === null || typeof value === 'boolean' || (typeof value === 'string' && oneLine(value)) || (typeof value === 'number' && numberValue(value))) return value;
  }
  if (isSeq(node) && !node.anchor && !node.tag && !node.commentBefore && (!node.comment || node.flow) && node.items.length <= 100) {
    const result: (string | number)[] = [];
    for (const item of node.items) {
      if (!simple(item) || !isScalar(item) || item.comment || item.commentBefore) return;
      if (typeof item.value === 'string' && oneLine(item.value) || typeof item.value === 'number' && numberValue(item.value)) result.push(item.value);
      else return;
    }
    return result;
  }
}

function inferred(value: PropertyValue): PropertyType {
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'boolean') return 'checkbox';
  if (typeof value === 'number') return 'number';
  if (value && dateText(value)) return 'date';
  if (value && dateTimeText(value)) return 'datetime';
  return 'text';
}

function parse(text: string, types: PropertyTypes) {
  const block = propertyBlock(text);
  if (!block) return { rows: [] as Row[] };
  const source = text.slice(block.start, block.close);
  let yaml: ReturnType<typeof parseDocument>;
  try { yaml = parseDocument(source, { stringKeys: true }); }
  catch { return { block, rows: [] as Row[], error: 'These properties need attention in Source.' }; }
  if (yaml.errors.length || yaml.warnings.length || !isMap(yaml.contents) || yaml.contents.anchor || yaml.contents.tag) {
    return { block, rows: [] as Row[], error: 'These properties need attention in Source.' };
  }
  const root = yaml.contents;
  let json = false;
  if (root.flow) {
    try { JSON.parse(source); json = true; } catch { /* Non-JSON flow maps stay in Source. */ }
  }
  if (root.items.length > 128) return { block, rows: [] as Row[], error: 'This property block is too large to edit here.' };
  const rows: Row[] = [];
  const seen = new Set<string>();
  for (const pair of root.items) {
    const { key } = pair;
    const value = pair.value === null || isNode(pair.value) ? pair.value : undefined;
    if (!isScalar(key) || typeof key.value !== 'string' || !key.range || !oneLine(key.value)) {
      return { block, rows: [] as Row[], error: 'This property block uses keys that must be edited in Source.' };
    }
    const name = key.value;
    const canonical = name.toLowerCase();
    if (seen.has(canonical)) return { block, rows: [] as Row[], error: 'Property names must be unique. Check Source for duplicates.' };
    seen.add(canonical);
    let decoded = value === undefined ? undefined : valueOf(value);
    const builtin = defaultPropertyType(name);
    if ((builtin === 'list' || builtin === 'tags') && typeof decoded === 'string') decoded = [decoded];
    const assigned = Object.hasOwn(types, canonical) ? types[canonical] : undefined;
    const type = builtin ?? assigned ?? inferred(decoded ?? null);
    const startsLine = key.range[0] === 0 || source[key.range[0] - 1] === '\n';
    const blockKey = startsLine && /^[\t ]*:/.test(source.slice(key.range[1]));
    const editable = decoded !== undefined && simple(key) && (root.flow ? json : blockKey);
    rows.push({ name, type, value: decoded ?? null, editable, key: key.range, valueRange: value?.range ?? [key.range[1] + 1, key.range[1] + 1, key.range[1] + 1] });
  }
  return { block, rows, json, error: root.flow && !json ? 'Edit this flow mapping in Source.' : undefined };
}

export function readProperties(text: string, types: PropertyTypes = {}): { rows: Property[]; error?: string } {
  const { rows, error } = parse(text, types);
  return { rows: rows.map(({ name, type, value, editable }) => ({ name, type, value, editable })), error };
}

function validValue(type: PropertyType, value: PropertyValue) {
  if (value === null) return true;
  switch (type) {
    case 'text': return typeof value === 'string' && oneLine(value);
    case 'number': return typeof value === 'number' && numberValue(value);
    case 'checkbox': return typeof value === 'boolean';
    case 'date': return typeof value === 'string' && dateText(value);
    case 'datetime': return typeof value === 'string' && dateTimeText(value);
    case 'list': case 'tags': return Array.isArray(value) && value.length <= 100 && value.every(item => typeof item === 'string' && oneLine(item) || type === 'list' && typeof item === 'number' && numberValue(item));
  }
}

function yamlValue(value: PropertyValue, type: PropertyType) {
  if (type === 'datetime' && typeof value === 'string') return value.length === 16 ? `${value}:00` : value;
  if (type === 'date' && typeof value === 'string') return value;
  return JSON.stringify(value);
}

function yamlName(name: string) {
  return /^[a-zA-Z_][a-zA-Z0-9_ -]*$/.test(name) && !/^(?:true|false|null)$/i.test(name) ? name : JSON.stringify(name);
}

function yamlRow(input: PropertyInput, eol: string, comment = '') {
  const prefix = `${yamlName(input.name)}:`;
  const value = input.value;
  if (Array.isArray(value) && value.length) return `${prefix}${comment}${eol}${value.map(item => `  - ${JSON.stringify(item)}${eol}`).join('')}`;
  return `${prefix} ${yamlValue(value, input.type)}${comment}${eol}`;
}

export function changeProperty(text: string, previous: string | undefined, next?: PropertyInput): { change: { from: number; to: number; insert: string } } | { error: string } {
  const { block, rows, error, json } = parse(text, {});
  if (error) return { error };
  if (previous === undefined && !next) return { error: 'No property to edit.' };
  const current = previous === undefined ? undefined : rows.find(row => row.name === previous);
  if (previous !== undefined && !current?.editable) return { error: 'This property must be edited in Source.' };
  if (next) {
    const name = next.name.trim();
    const canonical = name.toLowerCase();
    if (!name || name.length > 128 || !oneLine(name)) return { error: 'Enter a short, single-line property name.' };
    if (rows.some(row => row !== current && row.name.toLowerCase() === canonical)) return { error: 'A property with that name already exists.' };
    const type = defaultPropertyType(name) ?? next.type;
    if (type !== next.type || (type === 'tags' && canonical !== 'tags') || !validValue(type, next.value)) return { error: 'Enter a value that matches the property type.' };
    next = { ...next, name };
  }
  const eol = text.includes('\r\n') && !/(?<!\r)\n/.test(text) ? '\r\n' : '\n';
  const change = (from: number, to: number, insert: string) => ({ change: { from, to, insert } });
  const bom = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  if (!block && next) {
    const opening = openingFence.exec(text)?.[0].length;
    if (opening !== undefined) {
      const rest = text.slice(opening);
      if (/^[\t \r\n]*---[\t ]*(?:\r?\n|$)/.test(rest)) return change(opening, opening, yamlRow(next, eol));
      if (!rest.trim() && text.length <= limit) return change(opening, opening, `${yamlRow(next, eol)}---${eol}`);
      if (mappingLead.test(firstContent(rest) ?? '')) return { error: 'Close or shorten the existing YAML block in Source first.' };
    } else if (/^\uFEFF?---[\t ]*$/.test(text)) {
      return change(text.length, text.length, `${eol}${yamlRow(next, eol)}---${eol}`);
    }
    return change(bom, bom, `---${eol}${yamlRow(next, eol)}---${eol}${text.length > bom ? eol : ''}`);
  }
  if (!block) return { error: 'No properties found.' };
  if (json) {
    if (rows.some(row => !row.editable)) return { error: 'This JSON block contains complex properties. Edit it in Source.' };
    if (!next && rows.length === 1) return change(bom, block.end, '');
    return change(block.start, block.close, rows.flatMap(row => row === current ? (next ? [next] : []) : [row]).concat(!current && next ? [next] : []).map(row => yamlRow(row, eol)).join(''));
  }
  if (!current && next) return change(block.close, block.close, yamlRow(next, eol));
  if (!current) return { error: 'No properties found.' };
  const source = text.slice(block.start, block.close);
  const [keyStart, keyEnd] = current.key;
  const [valueStart, valueEnd, trailing] = current.valueRange;
  const firstBreak = source.indexOf('\n', keyEnd);
  const lineEnd = (firstBreak < 0 ? source.length : firstBreak + 1);
  const rowEnd = Math.max(lineEnd, trailing);
  const at = (offset: number) => block.start + offset;
  if (!next && rows.length === 1 && !(source.slice(0, keyStart) + source.slice(rowEnd)).trim()) return change(bom, block.end, '');
  if (!next) return change(at(keyStart), at(rowEnd), '');
  const key = current.name === next.name ? source.slice(keyStart, keyEnd) : yamlName(next.name);
  if (valueStart >= lineEnd || valueEnd > lineEnd) {
    const comment = /[\t ]*#[^\r\n]*/.exec(source.slice(keyEnd, lineEnd))?.[0] ?? '';
    return change(at(keyStart), at(rowEnd), yamlRow(next, eol, comment));
  }
  const insert = yamlValue(next.value, next.type);
  const between = source.slice(keyEnd, valueStart);
  const before = !/[\t ]$/.test(between) ? ' ' : '';
  const after = valueStart === valueEnd && source[valueEnd] === '#' ? ' ' : '';
  return change(at(keyStart), at(valueEnd), key + between + before + insert + after);
}
