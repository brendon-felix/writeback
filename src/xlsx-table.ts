import { unzipSync, zipSync } from 'fflate';
import { columnName } from './delimited-table';

const inputLimit = 8 * 1024 * 1024;
const expandedLimit = 32 * 1024 * 1024;
const maxRows = 10_000;
const maxColumns = 200;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const encode = new TextEncoder();
const namespaces = new Set(['http://schemas.openxmlformats.org/spreadsheetml/2006/main', 'http://purl.oclc.org/ooxml/spreadsheetml/main']);
const relationshipId = (sheet: Element) => Array.from(sheet.attributes).find(a => a.localName === 'id' && a.namespaceURI?.endsWith('/relationships'))?.value;
const children = (element: Element, name: string) => Array.from(element.children).filter(child => child.localName === name && child.namespaceURI === element.namespaceURI);
const child = (element: Element, name: string) => children(element, name)[0];

function xml(files: Record<string, Uint8Array>, path: string, name: string) {
  const bytes = Object.hasOwn(files, path) && files[path];
  if (!bytes) throw Error(`Missing ${name} in the workbook.`);
  const text = utf8.decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw Error('Unsupported declaration in workbook XML.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.documentElement?.localName !== name || doc.getElementsByTagName('parsererror').length) throw Error(`Invalid ${name} in the workbook.`);
  return doc;
}

function relationshipPath(part: string) {
  const slash = part.lastIndexOf('/') + 1;
  return `${part.slice(0, slash)}_rels/${part.slice(slash)}.rels`;
}

function targetPath(part: string, target: string) {
  const parts = target.startsWith('/') ? [] : part.split('/').slice(0, -1);
  if (!target || /[:\\?#]/.test(target)) throw Error('Invalid workbook path.');
  for (const component of target.split('/')) {
    if (!component || component === '.') continue;
    if (component === '..') {
      if (!parts.length) throw Error('Invalid workbook path.');
      parts.pop();
    } else parts.push(component);
  }
  return parts.join('/');
}

function relationships(files: Record<string, Uint8Array>, part: string) {
  return children(xml(files, part ? relationshipPath(part) : '_rels/.rels', 'Relationships').documentElement, 'Relationship')
    .filter(rel => rel.getAttribute('TargetMode') !== 'External');
}

function values(element?: Element) {
  if (!element) return '';
  const runs = children(element, 'r');
  const text = runs.length ? runs.map(run => child(run, 't')?.textContent ?? '').join('') : child(element, 't')?.textContent ?? '';
  return text.replace(/_x([0-9a-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function coordinate(ref: string | null) {
  const match = /^([A-Z]{1,3})([1-9]\d{0,6})$/.exec(ref ?? '');
  if (!match) return;
  let c = 0;
  for (const letter of match[1]) c = c * 26 + letter.charCodeAt(0) - 64;
  return { row: Number(match[2]) - 1, col: c - 1 };
}

export type WorkbookSheet = { name: string; path: string };
export type SheetGrid = { rows: string[][]; columns: number; locked: boolean; limited: boolean; readonly: (row: number, col: number) => boolean };

export function readWorkbook(buffer: ArrayBuffer) {
  if (buffer.byteLength > inputLimit) throw Error('Workbook is larger than 8 MiB.');
  let expanded = 0, entries = 0;
  const seen = new Set<string>();
  const files = unzipSync(new Uint8Array(buffer), { filter(file) {
    if (++entries > 1500 || (expanded += Math.max(file.originalSize, file.size)) > expandedLimit) throw Error('Workbook is too large to expand.');
    if (seen.has(file.name) || /(^|\/)(?:\.{1,2}|__proto__|constructor|prototype)(?:\/|$)|^\/|[\\:\x00-\x1f]/.test(file.name)) throw Error('Invalid workbook package entry.');
    seen.add(file.name);
    return true;
  } });
  const root = relationships(files, '').find(rel => rel.getAttribute('Type')?.endsWith('/officeDocument'));
  const workbookPath = targetPath('', root?.getAttribute('Target') ?? '');
  const workbook = xml(files, workbookPath, 'workbook').documentElement;
  if (!namespaces.has(workbook.namespaceURI ?? '')) throw Error('Unsupported workbook XML namespace.');
  const rels = relationships(files, workbookPath);
  const sharedRel = rels.find(rel => rel.getAttribute('Type')?.endsWith('/sharedStrings'));
  const shared = sharedRel ? children(xml(files, targetPath(workbookPath, sharedRel.getAttribute('Target') ?? ''), 'sst').documentElement, 'si').map(values) : [];
  const sheets: WorkbookSheet[] = [];
  const sheetList = child(workbook, 'sheets');
  for (const sheet of sheetList ? children(sheetList, 'sheet') : []) {
    if (['hidden', 'veryHidden'].includes(sheet.getAttribute('state') ?? '')) continue;
    const rel = rels.find(rel => rel.getAttribute('Id') === relationshipId(sheet) && rel.getAttribute('Type')?.endsWith('/worksheet'));
    if (rel) sheets.push({ name: sheet.getAttribute('name') ?? 'Sheet', path: targetPath(workbookPath, rel.getAttribute('Target') ?? '') });
  }
  if (!sheets.length) throw Error('No visible worksheets in this workbook.');
  const packageLocked = Object.keys(files).some(path => /^_xmlsignatures\/|\/vbaProject\.bin$/i.test(path)) || !!child(workbook, 'workbookProtection');
  const loaded = new Map<string, ReturnType<typeof load>>();
  const changed = new Set<string>();

  function load(path: string) {
    const doc = xml(files, path, 'worksheet');
    const sheet = doc.documentElement;
    const data = child(sheet, 'sheetData');
    if (!data || sheet.namespaceURI !== workbook.namespaceURI) throw Error('Unsupported worksheet.');
    const rowElements = new Map<number, Element>();
    const cells = new Map<string, Element>();
    const originalTypes = new Map<string, string | null>();
    let lastRow = 0, lastColumn = 0, limited = false, complexFormula = false;
    for (const row of children(data, 'row')) {
      const rowIndex = Number(row.getAttribute('r')) - 1;
      if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowElements.has(rowIndex)) throw Error('Unsupported worksheet row references.');
      rowElements.set(rowIndex, row);
      for (const cell of children(row, 'c')) {
        const address = cell.getAttribute('r');
        const position = coordinate(address);
        if (!address || !position || position.row !== rowIndex || cells.has(address)) throw Error('Unsupported worksheet cell references.');
        if (child(cell, 'f')?.hasAttribute('ref') && child(cell, 'f')?.getAttribute('t') !== 'shared') complexFormula = true;
        if (position.row >= maxRows || position.col >= maxColumns) { limited = true; continue; }
        cells.set(address, cell);
        if (child(cell, 'v') || child(cell, 'f') || child(cell, 'is')) {
          lastRow = Math.max(lastRow, position.row);
          lastColumn = Math.max(lastColumn, position.col);
        }
      }
    }
    const mergeList = child(sheet, 'mergeCells');
    const merged = (mergeList ? children(mergeList, 'mergeCell') : []).map(cell => {
      const [first, last] = (cell.getAttribute('ref') ?? '').split(':');
      return [coordinate(first), coordinate(last ?? first)] as const;
    });
    const locked = packageLocked || !!child(sheet, 'sheetProtection') || complexFormula ||
      merged.length > 512 || merged.some(([first, last]) => !first || !last);
    const isMerged = (row: number, col: number) => merged.some(([first, last]) =>
      first && last && row >= first.row && row <= last.row && col >= first.col && col <= last.col);
    return { doc, sheet, data, rowElements, cells, originalTypes, lastRow, lastColumn, locked, limited, isMerged };
  }

  function sheetAt(index: number) {
    const { path } = sheets[index];
    const current = loaded.get(path) ?? load(path);
    loaded.set(path, current);
    return current;
  }

  const addressOf = (row: number, col: number) => `${columnName(col)}${row + 1}`;
  const unsupportedCell = (cell?: Element) => !!cell && (!!child(cell, 'f') || cell.hasAttribute('cm') || cell.hasAttribute('vm') || cell.getAttribute('t') === 'e');

  function grid(index: number, rowLimit = maxRows, columnLimit = maxColumns): SheetGrid {
    const current = sheetAt(index);
    const columns = Math.min(current.lastColumn + 1, columnLimit);
    const rows = Array.from({ length: Math.min(current.lastRow + 1, rowLimit) }, () => [] as string[]);
    for (const [address, cell] of current.cells) {
      const { row, col } = coordinate(address)!;
      if (row >= rows.length || col >= columns) continue;
      const value = child(cell, 'v')?.textContent ?? '';
      const type = cell.getAttribute('t');
      rows[row][col] = type === 's' ? (value ? shared[Number(value)] ?? '' : '') : type === 'inlineStr' ? values(child(cell, 'is'))
        : type === 'b' ? value === '1' ? 'TRUE' : 'FALSE' : value || (child(cell, 'f') ? `=${child(cell, 'f')!.textContent ?? ''}` : '');
    }
    return { rows, columns, limited: current.limited, locked: current.locked,
      readonly: (row, col) => current.locked || current.isMerged(row, col) || unsupportedCell(current.cells.get(addressOf(row, col))) };
  }

  function edit(index: number, row: number, col: number, value: string) {
    const current = sheetAt(index);
    const address = addressOf(row, col);
    let cell = current.cells.get(address);
    if (current.locked || current.isMerged(row, col) || unsupportedCell(cell) || row < 0 || col < 0 || row > current.lastRow || col > current.lastColumn) return;
    if (value.length > 32767 || /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/.test(value)) throw Error('This value is too long or contains characters Excel cannot store.');
    const node = (name: string) => current.doc.createElementNS(current.sheet.namespaceURI, name);
    if (!cell) {
      let rowElement = current.rowElements.get(row);
      if (!rowElement) {
        rowElement = node('row');
        rowElement.setAttribute('r', String(row + 1));
        current.data.insertBefore(rowElement, children(current.data, 'row').find(next => Number(next.getAttribute('r')) > row + 1) ?? null);
        current.rowElements.set(row, rowElement);
      }
      cell = node('c');
      cell.setAttribute('r', address);
      rowElement.insertBefore(cell, Array.from(rowElement.children).find(next => next.localName !== 'c' || (coordinate(next.getAttribute('r'))?.col ?? -1) > col) ?? null);
      current.cells.set(address, cell);
    }
    if (!current.originalTypes.has(address)) current.originalTypes.set(address, cell.getAttribute('t'));
    const oldType = current.originalTypes.get(address);
    child(cell, 'v')?.remove();
    child(cell, 'is')?.remove();
    let content: Element | undefined;
    if (!value) cell.removeAttribute('t');
    else if (oldType === 'b' && /^(TRUE|FALSE)$/i.test(value)) {
      cell.setAttribute('t', 'b');
      content = node('v');
      content.textContent = value.toUpperCase() === 'TRUE' ? '1' : '0';
    } else if ((!oldType || oldType === 'n') && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value) && Number.isFinite(Number(value)) && value.split(/[eE]/)[0].replace(/\D/g, '').length <= 15) {
      cell.setAttribute('t', 'n');
      content = node('v');
      content.textContent = value;
    } else {
      cell.setAttribute('t', 'inlineStr');
      content = node('is');
      const text = node('t');
      text.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
      text.textContent = value.replace(/_x[0-9a-f]{4}_/gi, token => `_x005F_${token.slice(1)}`).replaceAll('\r', '_x000D_');
      content.append(text);
    }
    if (content) cell.prepend(content);
    // Let Excel recompute the optional used-range hint (including new cells).
    child(current.sheet, 'dimension')?.remove();
    changed.add(sheets[index].path);
  }

  function expand(index: number, axis: 'row' | 'column') {
    const current = sheetAt(index);
    if (current.locked) return;
    if (axis === 'row' && current.lastRow < maxRows - 1) current.lastRow++;
    if (axis === 'column' && current.lastColumn < maxColumns - 1) current.lastColumn++;
  }

  function save() {
    const output = { ...files };
    const serialize = new XMLSerializer();
    for (const path of changed) output[path] = encode.encode(serialize.serializeToString(loaded.get(path)!.doc));
    // Cached results stay readable in Writeback. Ask Excel to recalculate
    // them on opening the edited file without changing its calculation mode.
    if (changed.size && child(workbook, 'calcPr')) {
      const metadata = workbook.cloneNode(true) as Element;
      child(metadata, 'calcPr')!.setAttribute('fullCalcOnLoad', '1');
      output[workbookPath] = encode.encode(serialize.serializeToString(metadata));
    }
    const result = zipSync(output, { level: 3 });
    if (result.byteLength > inputLimit) throw Error('The saved workbook would exceed 8 MiB.');
    return result;
  }

  return { sheets, grid, edit, expand, save };
}

export type Workbook = ReturnType<typeof readWorkbook>;
