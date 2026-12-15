import {
  addCursorAbove, addCursorBelow, copyLineDown, cursorDocEnd, cursorDocStart, cursorLineEnd, cursorLineStart,
  deleteLine, isolateHistory, moveLineDown, moveLineUp, redo, selectLine, undo,
} from '@codemirror/commands';
import { ensureSyntaxTree, foldAll, toggleFold, unfoldAll } from '@codemirror/language';
import { countColumn, EditorSelection, Text } from '@codemirror/state';
import type { ChangeSpec, EditorState, Line, SelectionRange, StateCommand } from '@codemirror/state';
import type { Command, EditorView } from '@codemirror/view';
import type { SyntaxNode, Tree } from '@lezer/common';
import type { AppCommand } from './command-palette';
import { frontmatterEnd } from './frontmatter';
import { highlightColor, highlightPalette, isTagName } from './markdown-extras';

type Span = { from: number; to: number };
type Edit = Span & { insert: string };
type Plan = Edit & { anchor: number; head: number }; // relative to the replacement

type Context = {
  state: EditorState;
  tree: Tree;
  bodyStart: number;
  protected: (span: Span) => boolean;
};

// Most line commands don't include the last line when selection ends at column zero.
function selectedLines(doc: Text, { from, to }: Span, includeEndLine = false) {
  const first = doc.lineAt(from).number;
  const last = doc.lineAt(!includeEndLine && to > from ? to - 1 : to).number;
  return { first, last };
}

function context(state: EditorState, through: number, includeEndLine = false): Context | undefined {
  // Don't assume an unparsed part of a large note is safe to edit.
  const tree = ensureSyntaxTree(state, through, 50);
  if (!tree) return;
  const bodyStart = frontmatterEnd(state.doc);
  return { state, tree, bodyStart, protected(span) {
    const { first, last } = selectedLines(state.doc, span, includeEndLine);
    const start = state.doc.line(first).from, end = state.doc.line(last).to;
    if (start < bodyStart) return true;
    let blocked = false;
    tree.iterate({ from: start, to: end, enter(node) {
      if ((node.name === 'FencedCode' || node.name === 'CodeBlock') && node.from <= end && node.to >= start) {
        blocked = true;
        return false;
      }
    } });
    return blocked;
  } };
}

function forSelections(view: EditorView, make: (ctx: Context, range: SelectionRange) => Plan | null): boolean {
  const { state } = view;
  const through = state.doc.lineAt(state.selection.ranges.at(-1)!.to).to;
  const ctx = context(state, through);
  if (!ctx || state.selection.ranges.some(ctx.protected)) return false;
  const plans = state.selection.ranges.map(range => make(ctx, range));
  const unique: Plan[] = [];
  for (const plan of plans.filter((plan): plan is Plan => plan !== null).sort((a, b) => a.from - b.from || a.to - b.to)) {
    const prev = unique.at(-1);
    if (prev && (prev.to > plan.from || prev.from === plan.from)) {
      // Two cursors in the same markup/line may request one identical edit.
      // Conflicting replacements must not eat either selection's text.
      if (prev.from !== plan.from || prev.to !== plan.to || prev.insert !== plan.insert) return false;
    } else unique.push(plan);
  }
  if (!unique.length) return false;
  const starts = new Map<number, number>();
  let shift = 0;
  for (const edit of unique) {
    starts.set(edit.from, edit.from + shift);
    shift += edit.insert.length - (edit.to - edit.from);
  }
  const changes = state.changes(unique.map(asChange));
  const selection = EditorSelection.create(state.selection.ranges.map((range, i) => {
    const plan = plans[i];
    if (!plan) return range.map(changes);
    const start = starts.get(plan.from)!;
    return EditorSelection.range(start + plan.anchor, start + plan.head);
  }), state.selection.mainIndex);
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: 'input.palette', annotations: isolateHistory.of('full') });
  return true;
}

// CodeMirror offsets count LF and CRLF as one; Text bypasses the state-specific
// input separator, so inserted blocks stay multiline in CRLF notes too.
const asChange = ({ from, to, insert }: Edit): ChangeSpec => ({ from, to, insert: Text.of(insert.split('\n')) });

function editPrefixes(view: EditorView, edits: Edit[], event = 'input.palette') {
  if (!edits.length) return false;
  const { state } = view;
  const changes = state.changes(edits.map(asChange));
  const selection = EditorSelection.create(state.selection.ranges.map(range => {
    const from = changes.mapPos(range.from, 1);
    if (range.empty) return EditorSelection.cursor(from);
    const to = Math.max(from, changes.mapPos(range.to, -1));
    return range.anchor < range.head ? EditorSelection.range(from, to) : EditorSelection.range(to, from);
  }), state.selection.mainIndex);
  view.dispatch({ changes, selection, scrollIntoView: true, userEvent: event, annotations: isolateHistory.of('full') });
  return true;
}

function plan(range: SelectionRange, from: number, to: number, insert: string, start: number, end = start): Plan {
  const backward = range.anchor > range.head;
  return { from, to, insert, anchor: backward ? end : start, head: backward ? start : end };
}

function enclosing(tree: Tree, span: Span, predicate: (node: SyntaxNode) => boolean) {
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolve(span.from, side); node; node = node.parent) {
      if (node.from <= span.from && node.to >= span.to && predicate(node)) return node;
    }
  }
}

type Style = { marker: string; node: string; emoji?: string; color?: string };

function toggleStyle(view: EditorView, style: Style) {
  return forSelections(view, ({ state, tree }, range) => {
    const { doc } = state;
    const { from, to, empty } = range;
    const { marker, emoji = '' } = style;
    const wrapped = enclosing(tree, range, node => (node.name === style.node
      || (style.node === 'ObsidianComment' && node.name === 'ObsidianCommentBlock'))
      // Don't toggle a neighboring span when the caret is just outside it.
      && (!empty || (node.from < from && node.to > from)));
    const open = marker + emoji;
    if (!wrapped && empty && from >= open.length && doc.sliceString(from - open.length, from) === open
      && doc.sliceString(from, from + marker.length) === marker) {
      // An empty pair awaiting input (e.g. ****) isn't parsed as Markdown.
      const line = doc.lineAt(from);
      if (from - open.length >= line.from) return plan(range, from - open.length, from + marker.length, '', 0);
    }
    if (wrapped) {
      let bodyFrom: number, bodyTo: number;
      const first = wrapped.firstChild, last = wrapped.lastChild;
      if (first && last && first !== last) {
        bodyFrom = first.to;
        bodyTo = last.from;
      } else {
        bodyFrom = wrapped.from + marker.length;
        bodyTo = wrapped.to - marker.length;
      }
      if (wrapped.name === 'ObsidianCommentBlock') {
        if (doc.sliceString(bodyTo, wrapped.to) !== '%%') return null;
        if (doc.sliceString(bodyFrom, bodyFrom + 1) === '\n') bodyFrom++;
        if (bodyTo > bodyFrom && doc.sliceString(bodyTo - 1, bodyTo) === '\n') bodyTo--;
      }
      if (style.node === 'InlineCode') {
        const body = doc.sliceString(bodyFrom, bodyTo);
        if (/^ .* $/s.test(body) && /\S/.test(body)) { bodyFrom++; bodyTo--; }
      }
      const existing = style.node === 'ObsidianHighlight' ? highlightColor(doc.sliceString(bodyFrom, bodyTo)) : undefined;
      bodyFrom += existing?.length ?? 0;
      const body = doc.sliceString(bodyFrom, bodyTo);
      // A color change replaces the marker instead of nesting highlights.
      const prefix = emoji && existing?.color !== style.color ? open : '';
      const suffix = prefix ? marker : '';
      const offset = (pos: number) => prefix.length + Math.max(0, Math.min(body.length, pos - bodyFrom));
      return plan(range, wrapped.from, wrapped.to, prefix + body + suffix, offset(from), offset(to));
    }
    let body = doc.sliceString(from, to);
    if (body.includes('\n')) {
      if (style.node !== 'ObsidianComment' || body.includes('%%')) return null;
      return blockAround(state, range, { before: '%%\n', body, after: '\n%%' });
    }
    if (style.node === 'InlineCode') {
      const delimiter = '`'.repeat(longestRun(body, /`+/g) + 1);
      const padding = /^`|`$|^ .* $/s.test(body) && /\S/.test(body) ? ' ' : '';
      return plan(range, from, to, delimiter + padding + body + padding + delimiter, delimiter.length + padding.length,
        delimiter.length + padding.length + body.length);
    }
    if ((!empty && !body.trim()) || (style.node === 'MathInline' && /(?<!\\)\$/.test(body))
      || (style.node === 'ObsidianComment' && body.includes('%%'))) return null;
    // Leave selection padding outside emphasis, highlight and math delimiters.
    const leading = /^[\t ]*/.exec(body)![0], trailing = /[\t ]*$/.exec(body)![0];
    body = body.slice(leading.length, body.length - trailing.length);
    return plan(range, from, to, leading + open + body + marker + trailing,
      leading.length + open.length, leading.length + open.length + body.length);
  });
}

const clearableMarks: Readonly<Record<string, string>> = {
  StrongEmphasis: 'EmphasisMark', Emphasis: 'EmphasisMark', Strikethrough: 'StrikethroughMark',
  InlineCode: 'CodeMark', ObsidianHighlight: 'HighlightMark',
};

function clearFormatting(view: EditorView) {
  const { state } = view;
  const { ranges } = state.selection;
  const ctx = context(state, state.doc.lineAt(ranges.at(-1)!.to).to);
  if (!ctx || ranges.some(ctx.protected)) return false;
  const edits: Edit[] = [];
  const seen = new Set<number>();
  for (const range of ranges) ctx.tree.iterate({ from: range.from, to: range.to, enter(ref) {
    const { name, from, to } = ref;
    if (!Object.hasOwn(clearableMarks, name) || seen.has(from)) return;
    if (range.empty ? from >= range.from || to <= range.to : from < range.from || to > range.to) return;
    const marks = ref.node.getChildren(clearableMarks[name]);
    if (marks.length !== 2) return;
    seen.add(from);
    let bodyFrom = marks[0].to, bodyTo = marks[1].from;
    const body = state.doc.sliceString(bodyFrom, bodyTo);
    if (name === 'ObsidianHighlight') bodyFrom += highlightColor(body).length;
    if (name === 'InlineCode' && /^ .* $/s.test(body) && /\S/.test(body)) { bodyFrom++; bodyTo--; }
    edits.push({ from, to: bodyFrom, insert: '' }, { from: bodyTo, to, insert: '' });
  } });
  return editPrefixes(view, edits);
}

function deleteParagraph(view: EditorView) {
  return forSelections(view, ({ tree, state, bodyStart }, range) => {
    const paragraph = enclosing(tree, range, node => node.name === 'Paragraph' && node.parent?.name === 'Document');
    if (!paragraph || paragraph.from < bodyStart) return null;
    const first = state.doc.lineAt(paragraph.from), last = state.doc.lineAt(paragraph.to);
    return plan(range, first.from, Math.min(last.to + 1, state.doc.length), '', 0);
  });
}

function toggleListOrQuote(view: EditorView, kind: 'bullet' | 'numbered' | 'quote' | 'task' | 'status') {
  const { state } = view;
  const ranges = state.selection.ranges;
  const ctx = context(state, state.doc.lineAt(ranges.at(-1)!.to).to);
  if (!ctx || ranges.some(ctx.protected)) return false;
  const handled = new Set<number>(), edits: Edit[] = [];
  for (const range of ranges) {
    const { first, last } = selectedLines(state.doc, range);
    for (let n = first; n <= last; n++) {
      if (handled.has(n)) continue;
      handled.add(n);
      const line = state.doc.line(n);
      const prefix = /^[\t ]*/.exec(line.text)![0];
      const offset = line.from + prefix.length;
      const body = line.text.slice(prefix.length);
      if (!body.trim() || enclosing(ctx.tree, { from: offset, to: offset }, node =>
        /^(?:SetextHeading|Table|HTMLBlock|LinkReference|HorizontalRule)/.test(node.name))) continue;
      if (kind === 'quote') {
        const callout = enclosing(ctx.tree, { from: offset, to: offset }, node => node.name === 'Blockquote' && /^>\s*\[!/.test(state.doc.lineAt(node.from).text.trimStart()));
        if (callout) continue;
        const quote = /^>[\t ]?/.exec(body);
        edits.push({ from: offset, to: offset + (quote?.[0].length ?? 0), insert: quote ? '' : '> ' });
        continue;
      }
      if (body.startsWith('>')) continue; // Do not rewrite container prefixes.
      const list = /^(?:([-+*])|(\d{1,9}[.)]))[\t ]+/.exec(body);
      const afterMarker = offset + (list?.[0].length ?? 0);
      const task = list && /^\[(.)\](?:[\t ]+|$)/.exec(body.slice(list[0].length));
      if (kind === 'status') {
        if (task && /^[ xX]$/.test(task[1])) edits.push({ from: afterMarker + 1, to: afterMarker + 2, insert: task[1] === ' ' ? 'x' : ' ' });
      } else if (kind === 'task') {
        edits.push(task ? { from: afterMarker, to: afterMarker + task[0].length, insert: '' }
          : { from: afterMarker, to: afterMarker, insert: list ? '[ ] ' : '- [ ] ' });
      } else {
        const same = kind === 'bullet' ? list?.[1] : list?.[2];
        if (same && task) continue; // Leave the task a task rather than outputting a bare checkbox.
        edits.push({ from: offset, to: afterMarker, insert: same ? '' : kind === 'bullet' ? '- ' : '1. ' });
      }
    }
  }
  return editPrefixes(view, edits);
}

function longestRun(text: string, pattern: RegExp) {
  return Array.from(text.matchAll(pattern)).reduce((max, match) => Math.max(max, match[0].length), 0);
}

const headingLevel = (node: SyntaxNode) => Number(/^(?:ATX|Setext)Heading([1-6])$/.exec(node.name)?.[1] ?? 0);
const headingAt = (tree: Tree, line: Line) => {
  const from = line.from + (/^[\t ]*/.exec(line.text)?.[0].length ?? 0);
  return enclosing(tree, { from, to: from }, node => headingLevel(node) > 0);
};

function changeHeading(view: EditorView, levelFor: (current: number) => number, includeEndLine = false) {
  const { state } = view;
  const ctx = context(state, state.doc.lineAt(state.selection.ranges.at(-1)!.to).to, includeEndLine);
  if (!ctx || state.selection.ranges.some(ctx.protected)) return false;
  const handled = new Set<number>();
  const edits: Edit[] = [];
  for (const range of state.selection.ranges) {
    const { first, last } = selectedLines(state.doc, range, includeEndLine);
    for (let number = first; number <= last; number++) {
      const line = state.doc.line(number);
      const node = headingAt(ctx.tree, line);
      if (handled.has(node?.from ?? line.from)) continue;
      handled.add(node?.from ?? line.from);
      const current = node ? headingLevel(node) : 0;
      const level = Math.max(0, Math.min(6, levelFor(current)));
      if (level === current) continue;
      const prefix = level ? '#'.repeat(level) + ' ' : '';
      if (node?.name.startsWith('Setext')) {
        const title = state.doc.lineAt(node.from), underline = state.doc.lineAt(node.to);
        // Multiline Setext headings can't be converted to one ATX heading
        // without reflowing the text. Leave them alone.
        if (underline.number !== title.number + 1 || title.from < ctx.bodyStart || node.parent?.name !== 'Document') continue;
        if (prefix) edits.push({ from: node.from, to: node.from, insert: prefix });
        edits.push({ from: title.to, to: underline.to, insert: '' });
      } else if (node) {
        const start = node.from;
        const mark = node.getChild('HeaderMark')!;
        const text = state.doc.lineAt(start);
        const gap = /^[\t ]*/.exec(text.text.slice(mark.to - text.from))![0].length;
        edits.push({ from: start, to: mark.to + gap, insert: prefix });
        const close = node.lastChild;
        if (!prefix && close?.name === 'HeaderMark' && close.from !== mark.from) {
          const from = close.from - /[\t ]*$/.exec(state.doc.sliceString(mark.to + gap, close.from))![0].length;
          edits.push({ from, to: close.to, insert: '' });
        }
      } else {
        const [indent] = /^ {0,3}(?![\t ])/.exec(line.text) ?? [];
        // Don't turn list/quote markers, thematic breaks, or table rows into title text.
        if (indent === undefined || /^(?:>|[-+*](?:\s|$)|\d{1,9}[.)](?:\s|$)|\|)/.test(line.text.slice(indent.length))
          || enclosing(ctx.tree, { from: line.from + indent.length, to: line.to }, n => /^(?:HorizontalRule|Table|ListItem|HTMLBlock|MathDisplay)$/.test(n.name))) continue;
        if (line.length || range.empty) edits.push({ from: line.from + indent.length, to: line.from + indent.length, insert: prefix });
      }
    }
  }
  return editPrefixes(view, edits);
}

export function setHeadingLevel(view: EditorView, level: number) {
  if (view.state.readOnly || view.composing) return false;
  // Heading Shifter works on the cursor lines at both ends of a selection.
  return changeHeading(view, () => level, true);
}

// Keep block syntax on its own lines, with a blank separator from neighbors
// when needed. A mid-line selection can become a block without losing text.
function blockAround(state: EditorState, range: SelectionRange, { before, body, after }: { before: string; body: string; after: string }) {
  const { doc } = state;
  const { from, to } = range;
  const first = doc.lineAt(from), last = doc.lineAt(to);
  const left = from > first.from ? '\n\n'
    : first.number > 1 && doc.line(first.number - 1).text.trim() ? '\n' : '';
  const right = to < last.to ? '\n\n'
    : last.number < doc.lines && doc.line(last.number + 1).text.trim() ? '\n' : '';
  const start = left.length + before.length;
  return plan(range, from, to, left + before + body + after + right, start, start + body.length);
}

function blockSnippet(kind: 'code' | 'math' | 'callout'): Command {
  return view => forSelections(view, ({ state }, range) => {
    const body = state.doc.sliceString(range.from, range.to);
    if (kind === 'code') {
      const fence = '`'.repeat(Math.max(3, longestRun(body, /`+/g) + 1));
      return blockAround(state, range, { before: fence + '\n', body, after: '\n' + fence });
    }
    if (kind === 'math') {
      if (body.split('\n').some(line => /(?<![\\$])\$\$[\t ]*$/.test(line))) return null;
      return blockAround(state, range, { before: '$$\n', body, after: '\n$$' });
    }
    return blockAround(state, range, { before: '> [!note]\n> ', body: body.replace(/\n/g, '\n> '), after: '' });
  });
}

function insertBelow(state: EditorState, range: SelectionRange, text: string, from: number, to = from) {
  const { doc } = state;
  const { last } = selectedLines(doc, range);
  const line = doc.line(last);
  // Replace an empty line, otherwise leave the current line(s) untouched.
  const before = line.text.trim() ? '\n\n' : last > 1 && doc.line(last - 1).text.trim() ? '\n' : '';
  const after = last < doc.lines && doc.line(last + 1).text.trim() ? '\n' : '';
  return plan(range, line.to, line.to, before + text + after, before.length + from, before.length + to);
}

function relativeHeading(delta: number): Command {
  return view => forSelections(view, ({ state, tree, bodyStart }, range) => {
    const { last } = selectedLines(state.doc, range);
    const line = state.doc.line(last);
    let level = 0;
    tree.iterate({ from: bodyStart, to: line.to, enter(node) {
      const current = headingLevel(node.node);
      if (current && node.from >= bodyStart && node.from <= line.to && node.node.parent?.name === 'Document') level = current;
    } });
    const text = '#'.repeat(level ? Math.max(1, Math.min(6, level + delta)) : 1) + ' ';
    return insertBelow(state, range, text, text.length);
  });
}

const insertTag: Command = view => forSelections(view, ({ state }, range) => {
  const { doc } = state;
  const text = doc.sliceString(range.from, range.to).trim().replace(/^#/, '').replace(/[\t ]+/g, '-') || 'tag';
  if (!isTagName(text)) return null;
  const left = /[\p{L}\p{M}\p{N}_/#\\]$/u.test(doc.sliceString(Math.max(0, range.from - 2), range.from)) ? ' ' : '';
  const right = /^[\p{L}\p{M}\p{N}\p{S}_/\u200d-]/u.test(doc.sliceString(range.to, range.to + 2)) ? ' ' : '';
  return plan(range, range.from, range.to, left + '#' + text + right, left.length + 1, left.length + 1 + text.length);
});

const insertFootnote: Command = view => forSelections(view, ({ state }, range) => {
  const body = state.doc.sliceString(range.from, range.to);
  if (body.includes('\n')) return null;
  const escaped = body.replace(/[\\[\]]/g, '\\$&');
  return plan(range, range.from, range.to, '^[' + escaped + ']', 2, 2 + escaped.length);
});

function listIndent(view: EditorView, deeper: boolean) {
  const { state } = view;
  // Need the complete item to move its continuations and child lists together.
  const ctx = context(state, state.doc.length);
  if (!ctx || state.selection.ranges.some(ctx.protected)) return false;
  const items = new Map<number, SyntaxNode>();
  for (const range of state.selection.ranges) {
    const { first, last } = selectedLines(state.doc, range);
    if (range.empty || first === last) {
      const line = state.doc.line(first);
      const from = line.from + /^[\t ]*/.exec(line.text)![0].length;
      const item = enclosing(ctx.tree, { from, to: from }, node => node.name === 'ListItem');
      if (item) items.set(item.from, item);
    } else {
      ctx.tree.iterate({ from: state.doc.line(first).from, to: state.doc.line(last).to, enter(node) {
        if (node.name === 'ListItem' && state.doc.lineAt(node.from).number >= first) items.set(node.from, node.node);
      } });
    }
  }
  const edits: Edit[] = [];
  const space = (line: Line) => /^[\t ]*/.exec(line.text)![0];
  const column = (text: string) => countColumn(text, 4); // CommonMark tab stops
  let covered = -1;
  const moved = new Map<number, number>();
  for (const item of [...items.values()].sort((a, b) => a.from - b.from)) {
    if (item.from < covered || ctx.protected(item)) continue;
    const mark = item.getChild('ListMark')!;
    const first = state.doc.lineAt(mark.from);
    // Quote containers need their own indentation coordinate system.
    if (mark.from !== first.from + space(first).length) continue;
    const parent = item.parent?.parent;
    const reference = deeper ? item.prevSibling : parent?.name === 'ListItem' ? parent : null;
    const referenceMark = reference?.getChild('ListMark');
    if (!referenceMark) continue;
    const row = state.doc.lineAt(referenceMark.from);
    if (referenceMark.from !== row.from + space(row).length) continue;
    const markerEnd = referenceMark.to - row.from;
    const after = /^[\t ]*/.exec(row.text.slice(markerEnd))![0];
    const endColumn = column(row.text.slice(0, markerEnd));
    const gap = column(row.text.slice(0, markerEnd) + after) - endColumn;
    const previousTarget = moved.get(referenceMark.from);
    const target = deeper ? previousTarget ?? endColumn + (gap > 0 && gap <= 4 ? gap : 1) : column(space(row));
    const delta = target - column(space(first));
    if (deeper ? delta <= 0 : delta >= 0) continue;
    const last = state.doc.lineAt(item.to).number;
    // Skip lazy continuations that don't have enough indentation to shift.
    for (let n = first.number; n <= last; n++) {
      const line = state.doc.line(n);
      if (!line.text.trim() || column(space(line)) + delta < 0) continue;
      edits.push({ from: line.from, to: line.from + space(line).length, insert: ' '.repeat(column(space(line)) + delta) });
    }
    if (deeper && previousTarget === undefined) {
      // An ordered sublist interrupting its parent paragraph must start at 1.
      const value = state.doc.sliceString(mark.from, mark.to);
      if (/^(?!1[.)])\d+[.)]$/.test(value)) edits.push({ from: mark.from, to: mark.to - 1, insert: '1' });
    }
    // Subsequent selected siblings should follow under the same parent;
    // their previous sibling (before the edit) was itself moved.
    moved.set(mark.from, target);
    covered = item.to;
  }
  return editPrefixes(view, edits, 'input.indent');
}

function guardLineCommand(command: StateCommand): Command {
  return view => {
    const { state } = view;
    let ran = false;
    command({ state, dispatch(tr) {
      const spans: Span[] = [];
      tr.changes.iterChangedRanges((from, to) => spans.push({ from, to }));
      spans.push(...state.selection.ranges);
      const end = state.doc.lineAt(spans.reduce((end, span) => Math.max(end, span.to), 0)).to;
      const ctx = context(state, end);
      if (!ctx || spans.some(ctx.protected)) return;
      view.dispatch(tr);
      ran = true;
    } });
    return ran;
  };
}

const guardedDeleteLine: Command = view => {
  const { state } = view;
  const through = state.doc.lineAt(state.selection.ranges.at(-1)!.to).to;
  const ctx = context(state, through);
  if (!ctx || state.selection.ranges.some(range => {
    const { first, last } = selectedLines(state.doc, range);
    // CodeMirror removes the preceding newline when possible.
    return ctx.protected({ from: Math.max(0, state.doc.line(first).from - 1), to: state.doc.line(last).to });
  })) return false;
  return deleteLine(view);
};

async function copyLines(view: EditorView, write: (text: string) => Promise<void>, cut: boolean, markdown = true) {
  const { state } = view;
  const groups: { first: number; last: number }[] = [];
  for (const range of state.selection.ranges) {
    const group = selectedLines(state.doc, range);
    const previous = groups.at(-1);
    if (previous && group.first <= previous.last + 1) previous.last = Math.max(previous.last, group.last);
    else groups.push(group);
  }
  const spans = groups.map(({ first, last }) => ({ from: state.doc.line(first).from, to: state.doc.line(last).to }));
  const yamlEnd = markdown ? frontmatterEnd(state.doc) : 0;
  if (cut && (state.readOnly || view.composing || spans.some(({ from }) => from < yamlEnd))) return;
  await write(spans.map(({ from, to }) => state.sliceDoc(from, to) + state.lineBreak).join(''));
  if (!cut || view.state !== state || !view.dom.isConnected) return;
  const changes = spans.map(({ from, to }) => ({
    from: to === state.doc.length && from > yamlEnd ? from - 1 : from,
    to: Math.min(state.doc.length, to + 1),
  }));
  view.dispatch({ changes, userEvent: 'delete.cut', annotations: isolateHistory.of('full'), scrollIntoView: true });
  view.focus();
}

/** Commands are bound to one view; state and selection are read on invocation. */
export function editorPaletteCommands(view: EditorView, clipboard?: { write: (text: string) => Promise<void>; error: () => void }, markdown = true): AppCommand[] {
  const action = (id: string, label: string, run: Command, keywords?: string): AppCommand => ({
    id: 'editor:' + id, label, keywords, run() { if (run(view)) view.focus(); },
  });
  const edit = (id: string, label: string, run: Command, keywords?: string) => action(id, label,
    view => !view.state.readOnly && !view.composing && run(view), keywords);
  const style = (id: string, label: string, marker: string, node: string, keywords?: string) =>
    edit(id, label, view => toggleStyle(view, { marker, node }), keywords);
  return [
    ...(!view.state.readOnly ? [
      ...(markdown ? [
      style('toggle-bold', 'Toggle Bold', '**', 'StrongEmphasis'),
      style('toggle-italics', 'Toggle Italic', '*', 'Emphasis', 'italics emphasis'),
      style('toggle-strikethrough', 'Toggle Strikethrough', '~~', 'Strikethrough'),
      style('toggle-highlight', 'Toggle Highlight', '==', 'ObsidianHighlight'),
      ...highlightPalette.map(({ color, label, emoji }) => edit(`toggle-highlight-${color}`, `Toggle ${label} Highlight`,
        view => toggleStyle(view, { marker: '==', node: 'ObsidianHighlight', emoji, color }), 'color')),
      style('toggle-comments', 'Toggle Comment', '%%', 'ObsidianComment'),
      style('toggle-inline-math', 'Toggle Inline Math', '$', 'MathInline', 'latex equation'),
      style('toggle-code', 'Toggle Inline Code', '`', 'InlineCode', 'backtick monospace'),
      edit('clear-formatting', 'Clear Inline Formatting', clearFormatting),
      edit('delete-paragraph', 'Delete Paragraph', deleteParagraph),
      edit('set-heading', 'Toggle Heading', view => changeHeading(view, level => level ? 0 : 1)),
      edit('set-heading-0', 'Remove Heading', view => setHeadingLevel(view, 0)),
      ...[1, 2, 3, 4, 5, 6].map(level => edit(`set-heading-${level}`, `Set as Heading ${level}`,
        view => setHeadingLevel(view, level), `h${level}`)),
      edit('decrease-heading', 'Promote Heading', view => changeHeading(view, level => level > 1 ? level - 1 : level), 'shift up decrease higher'),
      edit('increase-heading', 'Demote Heading', view => changeHeading(view, level => level ? level + 1 : 0), 'shift down increase deeper'),
      edit('insert-heading-current', 'Insert Heading at Current Level', relativeHeading(0), 'same sibling'),
      edit('insert-heading-higher', 'Insert Heading One Level Higher', relativeHeading(-1), 'parent promote'),
      edit('insert-heading-deeper', 'Insert Heading One Level Deeper', relativeHeading(1), 'child demote'),
      edit('insert-table', 'Insert Table', view => forSelections(view, ({ state }, range) =>
        insertBelow(state, range, '| Column 1 | Column 2 |\n| --- | --- |\n|  |  |', 2, 10))),
      edit('insert-horizontal-rule', 'Insert Horizontal Rule', view => forSelections(view, ({ state }, range) =>
        insertBelow(state, range, '---\n', 4)), 'divider separator'),
      edit('insert-code-block', 'Insert Code Block', blockSnippet('code'), 'fenced code'),
      edit('insert-callout', 'Insert Callout', blockSnippet('callout'), 'admonition note quote'),
      edit('insert-mathblock', 'Insert Math Block', blockSnippet('math'), 'latex equation'),
      edit('insert-footnote', 'Insert Inline Footnote', insertFootnote),
      edit('insert-tag', 'Insert Tag', insertTag, 'add hashtag'),
      edit('indent-list', 'Indent List Item', view => listIndent(view, true), 'nest'),
      edit('unindent-list', 'Unindent List Item', view => listIndent(view, false), 'outdent'),
      edit('toggle-bullet-list', 'Toggle Bullet List', view => toggleListOrQuote(view, 'bullet')),
      edit('toggle-numbered-list', 'Toggle Numbered List', view => toggleListOrQuote(view, 'numbered')),
      edit('toggle-blockquote', 'Toggle Blockquote', view => toggleListOrQuote(view, 'quote')),
      edit('cycle-list-checklist', 'Toggle Checklist', view => toggleListOrQuote(view, 'task'), 'cycle bullet checkbox'),
      edit('toggle-checklist-status', 'Toggle Checkbox Status', view => toggleListOrQuote(view, 'status')),
      ] : []),
      edit('swap-line-up', 'Move Line Up', markdown ? guardLineCommand(moveLineUp) : moveLineUp),
      edit('swap-line-down', 'Move Line Down', markdown ? guardLineCommand(moveLineDown) : moveLineDown),
      edit('duplicate-lines', 'Duplicate Lines', markdown ? guardLineCommand(copyLineDown) : copyLineDown, 'copy line'),
      edit('delete-line', 'Delete Line', markdown ? guardedDeleteLine : deleteLine),
      edit('undo', 'Undo', undo),
      edit('redo', 'Redo', redo),
    ] : []),
    ...(clipboard ? [
      { id: 'editor:copy-lines', label: 'Copy Lines', run: () => { void copyLines(view, clipboard.write, false, markdown).catch(clipboard.error); } },
      ...(!view.state.readOnly ? [{ id: 'editor:cut-lines', label: 'Cut Lines', run: () => { void copyLines(view, clipboard.write, true, markdown).catch(clipboard.error); } }] : []),
    ] : []),
    action('select-lines', 'Select Lines', selectLine),
    action('add-cursor-above', 'Add Cursor Above', addCursorAbove),
    action('add-cursor-below', 'Add Cursor Below', addCursorBelow),
    action('cursor-line-start', 'Go to Start of Line', cursorLineStart),
    action('cursor-line-end', 'Go to End of Line', cursorLineEnd),
    action('cursor-doc-start', 'Go to Start of Document', cursorDocStart, 'top'),
    action('cursor-doc-end', 'Go to End of Document', cursorDocEnd, 'bottom'),
    action('toggle-fold', 'Toggle Fold on Current Line', toggleFold),
    action('fold-all', 'Fold All', foldAll, 'collapse headings lists'),
    action('unfold-all', 'Unfold All', unfoldAll, 'expand headings lists'),
  ];
}
