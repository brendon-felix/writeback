import type { BlockContext, BlockParser, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

const dollar = 36;
const newLine = (char: number) => char === 10 || char === 13;
const space = (char: number) => char === 32 || char === 9 || newLine(char);
const highlight = { resolve: 'ObsidianHighlight', mark: 'HighlightMark' };
const inlineHtml = /^(?:<(u|s|del|ins|mark|sub|sup|kbd|span|small|em|strong|b|i|a|abbr|code|q|iframe)\b(?:[^<>"']|"[^"]*"|'[^']*')*>|<(?:br|wbr)\s*\/?>)/i;
const mathFence = /^\$\$(?!\$)/;
const matchingFence = /^\$\$[\t ]*$/;
const attachedMathBoundary = /^(?:\s*$| {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}))/;
const tagPath = /^[\p{L}\p{M}\p{N}\p{S}_\u200d-]+(?:\/[\p{L}\p{M}\p{N}\p{S}_\u200d-]+)*$/u;

export function isTagName(name: string) {
  return name.length <= 235 && name.split('/').length <= 32 && tagPath.test(name) && /[\p{L}\p{S}_-]/u.test(name);
}

function displayClose(text: string, start = 0) {
  const end = text.trimEnd().length - 2;
  if (end < start || text.slice(end, end + 2) !== '$$' || (end > start && text[end - 1] === '$')) return -1;
  let escapes = 0;
  for (let at = end - 1; at >= start && text[at] === '\\'; at--) escapes++;
  return escapes % 2 ? -1 : end;
}

function findInlineEnd(cx: InlineContext, start: number, char: number, count: number) {
  for (let at = start; at < cx.end; at++) {
    const next = cx.char(at);
    if (newLine(next)) break;
    if (next === 92) at++;
    else if (next === char && (count === 1 || cx.char(at + 1) === char)) return at;
  }
  return -1;
}

function blockStart(cx: BlockContext, line: Line, pattern: RegExp) {
  return cx.depth === 1 && line.indent < 4 && pattern.test(line.text.slice(line.pos));
}

const mathBlock: BlockParser = {
  name: 'MathDisplay', before: 'FencedCode',
  endLeaf(cx, line) { return blockStart(cx, line, mathFence); },
  parse(cx, line) {
    if (!blockStart(cx, line, mathFence)) return false;
    const from = cx.lineStart + line.pos;
    const first = line.text.slice(line.pos);
    const markers = [cx.elt('MathMark', from, from + 2)];
    const end = displayClose(first, 2);
    if (end > 2) {
      markers.push(cx.elt('MathMark', from + end, from + end + 2));
      cx.nextLine();
    } else {
      const standalone = matchingFence.test(first);
      // Attached math is paragraph-scoped. Leave the following blank line,
      // heading, or code fence to Markdown even if the equation is unfinished.
      let hasLine = cx.nextLine();
      while (hasLine && (standalone || !attachedMathBoundary.test(line.text))) {
        const close = displayClose(line.text);
        if (close >= 0) {
          const to = cx.lineStart + close;
          markers.push(cx.elt('MathMark', to, to + 2));
          cx.nextLine();
          break;
        }
        hasLine = cx.nextLine();
      }
    }
    cx.addElement(cx.elt('MathDisplay', from, cx.prevLineEnd(), markers));
    return true;
  },
};

const commentBlock: BlockParser = {
  name: 'ObsidianCommentBlock', before: 'HTMLBlock',
  endLeaf(cx, line) { return blockStart(cx, line, /^%%/); },
  parse(cx, line) {
    if (!blockStart(cx, line, /^%%/)) return false;
    // Same-line comments are inline, so ordinary Markdown after them survives.
    if (line.text.indexOf('%%', line.pos + 2) >= 0) return false;
    const from = cx.lineStart + line.pos;
    let close = -1;
    while (cx.nextLine()) {
      const marker = /(?<!\\)%%/.exec(line.text);
      if (!marker) continue;
      const after = marker.index + 2;
      close = cx.lineStart + after;
      cx.addElement(cx.elt('ObsidianCommentBlock', from, close));
      if (line.text.slice(after).trim()) {
        cx.addElement(cx.elt('Paragraph', close, cx.lineStart + line.text.length, cx.parser.parseInline(line.text.slice(after), close)));
      }
      cx.nextLine();
      break;
    }
    if (close < 0) cx.addElement(cx.elt('ObsidianCommentBlock', from, cx.prevLineEnd()));
    return true;
  },
};

const definition = /^\[\^([^\]\s]+)\]:[\t ]*/;
const footnoteBlock: BlockParser = {
  name: 'FootnoteDefinition', before: 'LinkReference',
  parse(cx, line) {
    if (!blockStart(cx, line, definition)) return false;
    const start = cx.lineStart + line.pos;
    const prefix = definition.exec(line.text.slice(line.pos))![0];
    const labelEnd = start + prefix.length;
    const parts = [cx.elt('FootnoteMark', start, labelEnd), ...cx.parser.parseInline(line.text.slice(line.pos + prefix.length), labelEnd)];
    while (/^(?: {2,}|\t)\S/.test(cx.peekLine()) && cx.nextLine()) {
      parts.push(...cx.parser.parseInline(line.text.slice(line.pos), cx.lineStart + line.pos));
    }
    cx.nextLine();
    cx.addElement(cx.elt('FootnoteDefinition', start, cx.prevLineEnd(), parts));
    return true;
  },
};

export const markdownExtras: MarkdownConfig = {
  defineNodes: [
    { name: 'MathDisplay', block: true, style: tags.special(tags.monospace) },
    { name: 'MathInline', style: tags.special(tags.monospace) }, 'MathMark',
    'ObsidianHighlight', 'HighlightMark',
    { name: 'ObsidianComment', style: tags.comment },
    { name: 'ObsidianCommentBlock', block: true, style: tags.comment },
    { name: 'FootnoteDefinition', block: true }, 'FootnoteMark', 'FootnoteReference', 'InlineFootnote', 'InlineFootnoteMark',
    { name: 'ObsidianTag', style: tags.labelName }, 'InlineHtmlSpan', 'BlockId',
  ],
  parseBlock: [footnoteBlock, mathBlock, commentBlock],
  parseInline: [
    { name: 'MathInline', after: 'Escape', parse(cx, next, from) {
      if (next !== dollar || cx.char(from - 1) === dollar || cx.char(from + 1) === dollar || space(cx.char(from + 1))) return -1;
      const end = findInlineEnd(cx, from + 1, dollar, 1);
      if (end <= from + 1 || space(cx.char(end - 1)) || cx.char(end + 1) === dollar || /\d/.test(cx.slice(end + 1, end + 2))) return -1;
      return cx.addElement(cx.elt('MathInline', from, end + 1));
    } },
    { name: 'ObsidianHighlight', after: 'Escape', parse(cx, next, from) {
      if (next !== 61 || cx.char(from + 1) !== 61 || cx.char(from - 1) === 61 || cx.char(from + 2) === 61) return -1;
      return cx.addDelimiter(highlight, from, from + 2, from + 2 < cx.end && !space(cx.char(from + 2)), from > cx.offset && !space(cx.char(from - 1)));
    } },
    { name: 'ObsidianComment', after: 'Escape', parse(cx, next, from) {
      if (next !== 37 || cx.char(from + 1) !== 37) return -1;
      const end = findInlineEnd(cx, from + 2, 37, 2);
      return end < 0 ? -1 : cx.addElement(cx.elt('ObsidianComment', from, end + 2));
    } },
    { name: 'FootnoteReference', before: 'Link', parse(cx, next, from) {
      if (next !== 91 || cx.char(from + 1) !== 94) return -1;
      const match = /^\[\^[^\]\s]+\]/.exec(cx.slice(from, Math.min(from + 256, cx.end)));
      return match ? cx.addElement(cx.elt('FootnoteReference', from, from + match[0].length)) : -1;
    } },
    { name: 'InlineFootnote', after: 'Escape', parse(cx, next, from) {
      if (next !== 94 || cx.char(from + 1) !== 91) return -1;
      let depth = 1;
      for (let at = from + 2; at < Math.min(cx.end, from + 2048); at++) {
        const char = cx.char(at);
        if (newLine(char)) return -1;
        if (char === 92) at++;
        else if (char === 91) depth++;
        else if (char === 93 && --depth === 0) {
          const body = cx.slice(from + 2, at);
          if (!body.trim()) return -1;
          // Do not recursively parse footnotes inside footnotes.
          const inline = body.includes('^[') ? [] : cx.parser.parseInline(body, from + 2);
          return cx.addElement(cx.elt('InlineFootnote', from, at + 1, [
            cx.elt('InlineFootnoteMark', from, from + 2), ...inline, cx.elt('InlineFootnoteMark', at, at + 1),
          ]));
        }
      }
      return -1;
    } },
    { name: 'BlockId', after: 'Escape', parse(cx, next, from) {
      if (next !== 94 || (from !== cx.offset && !space(cx.char(from - 1)))) return -1;
      const marker = /^\^[a-z\d-]+(?=[\t ]*(?:\r?\n|$))/i.exec(cx.slice(from, Math.min(from + 256, cx.end)))?.[0];
      return marker ? cx.addElement(cx.elt('BlockId', from, from + marker.length)) : -1;
    } },
    { name: 'ObsidianTag', after: 'Escape', parse(cx, next, from) {
      if (next !== 35 || /[\p{L}\p{M}\p{N}_/#]$/u.test(cx.slice(Math.max(from - 2, cx.offset), from))) return -1;
      const tag = /^#[\p{L}\p{M}\p{N}\p{S}_/\u200d-]+/u.exec(cx.slice(from, Math.min(from + 237, cx.end)))?.[0];
      if (!tag || !isTagName(tag.slice(1))) return -1;
      return cx.addElement(cx.elt('ObsidianTag', from, from + tag.length));
    } },
    { name: 'InlineHtmlSpan', before: 'HTMLTag', parse(cx, next, from) {
      if (next !== 60) return -1;
      const text = cx.slice(from, Math.min(from + 8192, cx.end)).split(/\r?\n/, 1)[0];
      const opening = inlineHtml.exec(text);
      if (!opening) return -1;
      if (!opening[1]) return cx.addElement(cx.elt('InlineHtmlSpan', from, from + opening[0].length));
      const escaped = opening[1]; // selected from a fixed tag list
      const tags = new RegExp(`<(/?)${escaped}(?=[\\s>])(?:[^<>"']|"[^"]*"|'[^']*')*>`, 'gi');
      tags.lastIndex = opening[0].length;
      let depth = 1;
      for (let tag = tags.exec(text); tag; tag = tags.exec(text)) {
        depth += tag[1] ? -1 : 1;
        if (depth === 0) return cx.addElement(cx.elt('InlineHtmlSpan', from, from + tags.lastIndex));
      }
      return -1;
    } },
  ],
};

export const highlightColors: Record<string, string> = {
  '🔴': 'red', '🟥': 'red', '🟠': 'orange', '🟧': 'orange', '🟡': 'yellow', '🟨': 'yellow',
  '🟢': 'green', '🟩': 'green', '🔵': 'blue', '🟦': 'blue', '🟣': 'purple', '🟪': 'purple',
};

export function highlightColor(body: string) {
  const emoji = Array.from(body.slice(0, 2))[0];
  const color = highlightColors[emoji];
  return { color, length: color ? emoji.length : 0 };
}