import { parser, Strikethrough } from '@lezer/markdown';
import type { Element } from '@lezer/markdown';
import { markdownExtras } from './markdown-extras';

// Board text is Markdown source. Every source line stays one line on the board.
export type TextStyle = { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean; highlight?: boolean };
/** `mark` runs are syntax: shown while editing, hidden otherwise. */
export type TextRun = { from: number; to: number; text: string; style: TextStyle; mark?: boolean };
export type TextLine = { from: number; to: number; scale: number; runs: TextRun[]; embed?: string };

const wikiEmbed = /^!\[\[([^\[\]]+)\]\]$/;
const markdownEmbed = /^!\[((?:\\.|[^\]\\])*)\]\((?:<([^<>]+)>|((?:[^\s()\\]|\([^\s()]*\))+))(?:\s+"[^"]*")?\)$/;

/** What `![[file#part|label]]` or `![label](file)` points at, or nothing if this isn't an embed. */
export function embedTarget(source: string): { target: string; part?: string; label: string; wiki: boolean; remote: boolean } | undefined {
  const wiki = wikiEmbed.exec(source);
  const markdown = wiki ? null : markdownEmbed.exec(source);
  if (!wiki && !markdown) return;
  const [address, label = ''] = wiki ? wiki[1].replace(/\\\|/g, '|').split(/\|(.*)/s) : [markdown![2] ?? markdown![3], markdown![1]];
  const hash = address.indexOf('#');
  let target = (hash < 0 ? address : address.slice(0, hash)).trim();
  let part = hash < 0 ? undefined : address.slice(hash + 1).trim() || undefined;
  const remote = !wiki && /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(target);
  if (!wiki && !remote) {
    try { target = decodeURIComponent(target); part = part && decodeURIComponent(part); } catch { return; }
  }
  return target ? { target, part, label: label.trim(), wiki: !!wiki, remote } : undefined;
}

const headingScale = [2, 1.5, 1.25, 1.1, 1, 1];
const inline = parser.configure([Strikethrough, markdownExtras]);
const styles: Record<string, TextStyle> = {
  StrongEmphasis: { bold: true }, Emphasis: { italic: true }, Strikethrough: { strike: true },
  InlineCode: { code: true }, ObsidianHighlight: { highlight: true },
};
const marks = new Set(['EmphasisMark', 'StrikethroughMark', 'CodeMark', 'HighlightMark']);

function readLine(source: string, start: number): TextLine {
  const embed = source.trim();
  if (embed.startsWith('![') && embedTarget(embed)) {
    return { from: start, to: start + source.length, scale: 1, embed, runs: [{ from: start, to: start + source.length, text: source, style: {} }] };
  }
  const runs: TextRun[] = [];
  const end = start + source.length;
  const push = (from: number, to: number, style: TextStyle, mark?: boolean) => {
    if (from < to) runs.push({ from, to, text: source.slice(from - start, to - start), style, ...(mark ? { mark } : {}) });
  };
  const heading = /^ {0,3}(#{1,6})[ \t]+/.exec(source);
  const list = heading ? null : /^(\s*)[-*+] (?:\[([ xX])\] )?/.exec(source);
  const base: TextStyle = heading ? { bold: true } : {};
  let at = start;
  if (heading) { at += heading[0].length; push(start, at, base, true); }
  else if (list) {
    const indent = start + list[1].length;
    at += list[0].length;
    push(start, indent, base);
    runs.push({ from: indent, to: at, text: list[2] === undefined ? '• ' : list[2] === ' ' ? '☐ ' : '☑ ', style: base });
  }
  const walk = (nodes: readonly Element[], from: number, to: number, style: TextStyle) => {
    for (const node of nodes) {
      const name = inline.nodeSet.types[node.type].name;
      const added = styles[name];
      if (!added && !marks.has(name) && name !== 'Escape') continue; // Links, maths and HTML stay as written.
      push(from, node.from, style);
      from = node.to;
      if (added) walk((node as unknown as { children: readonly Element[] }).children, node.from, node.to, { ...style, ...added });
      else if (name === 'Escape') { push(node.from, node.from + 1, style, true); push(node.from + 1, node.to, style); }
      else push(node.from, node.to, style, true);
    }
    push(from, to, style);
  };
  walk(inline.parseInline(source.slice(at - start), at), at, end, base);
  return { from: start, to: end, scale: heading ? headingScale[heading[1].length - 1] : 1, runs };
}

const parsed = new WeakMap<{ text: string }, TextLine[]>();

export function readText(text: string): TextLine[] {
  let at = 0;
  return text.split('\n').map(line => {
    const read = readLine(line, at);
    at += line.length + 1;
    return read;
  });
}

/** Items are replaced rather than changed, so each needs parsing once. */
export function textLines(item: { text: string }): TextLine[] {
  let lines = parsed.get(item);
  if (!lines) parsed.set(item, lines = readText(item.text));
  return lines;
}

export const shownRuns = (line: TextLine) => line.runs.filter(run => !run.mark);

export function styleClass({ bold, italic, strike, code, highlight }: TextStyle) {
  return [bold && 'bt-bold', italic && 'bt-italic', strike && 'bt-strike', code && 'bt-code', highlight && 'bt-highlight'].filter(Boolean).join(' ');
}
