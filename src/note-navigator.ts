import { Text } from '@codemirror/state';
import { markdownLanguage } from './editor';
import { frontmatterEnd } from './frontmatter';
import type { NoteSummary } from './native';
import { linkParts, referenceKey, relativeLink, wikiTarget } from './preview-widgets';

export type NavigatorMode = 'outline' | 'outgoing' | 'backlinks';
export type NoteLinkResolver = (target: string, sourceId: string, relative?: boolean) => string | undefined;
export type NavigatorRead = (id: string, signal: AbortSignal) => Promise<string>;

export const navigatorLimits = { characters: 64_000, sources: 40, matches: 100, rows: 300 } as const;

type Heading = { label: string; level: number; position: number };
type NoteLink = { label: string; target: string; heading?: string; relative: boolean; position: number };
type Backlink = { id: string; title: string; line: number; position: number; label: string };
export type BacklinkScan = { matches: Backlink[]; scanned: number; failed: number; oversized: number; limited: boolean };

const headingPattern = /^(ATX|Setext)Heading([1-6])$/;
const opaque = new Set(['FencedCode', 'CodeBlock', 'InlineCode', 'HTMLBlock', 'Comment', 'CommentBlock', 'ObsidianComment', 'ObsidianCommentBlock']);
const display = (label: string) => label.trim().replace(/\s+/g, ' ');

export function inspectNote(text: string) {
  const headings: Heading[] = [];
  const links: NoteLink[] = [];
  let truncated = text.length > navigatorLimits.characters;
  if (truncated) return { headings, links, truncated };

  // Match CodeMirror's line endings so the offsets can be used as selections.
  const doc = Text.of(text.split(/\r\n?|\n/));
  const start = frontmatterEnd(doc);
  const source = doc.sliceString(start);
  const slice = (from: number, to: number) => source.slice(from, to);
  const tree = markdownLanguage.language.parser.parse(source);
  const references = new Map<string, string>();
  tree.iterate({ enter({ node, name }) {
    if (opaque.has(name)) return false;
    if (name !== 'LinkReference') return;
    const label = node.getChild('LinkLabel');
    const url = node.getChild('URL');
    if (label && url) {
      const key = referenceKey(slice(label.from, label.to));
      if (!references.has(key)) references.set(key, slice(url.from, url.to));
    }
    return false;
  } });

  function add(link: NoteLink) {
    if (links.length < navigatorLimits.rows) links.push(link);
    else truncated = true;
  }
  tree.iterate({ enter({ node, name, from, to }) {
    if (opaque.has(name) || name === 'LinkReference') return false;
    const heading = headingPattern.exec(name);
    if (heading) {
      const marks = node.getChildren('HeaderMark');
      const label = heading[1] === 'Setext' ? slice(from, marks.at(-1)?.from ?? to)
        : slice(marks[0]?.to ?? from, marks.length > 1 ? marks.at(-1)!.from : to);
      if (headings.length < navigatorLimits.rows) headings.push({ label: display(label) || '(Untitled heading)', level: Number(heading[2]), position: start + from });
      else truncated = true;
    } else if (name === 'WikiLink' || name === 'WikiEmbed') {
      const raw = slice(from + (name === 'WikiEmbed' ? 3 : 2), to - 2);
      const { id, heading, pipe, incomplete } = wikiTarget(raw);
      if (!incomplete && (id || heading)) {
        add({ label: display(pipe < 0 ? raw : raw.slice(pipe + 1)), target: id, heading, relative: false, position: start + from });
      }
      return false;
    } else if (name === 'Link' || name === 'Image') {
      const parts = linkParts(node, slice, references);
      const local = parts && relativeLink(parts.target);
      if (parts && local && (local.id || local.heading)) {
        add({ label: display(slice(parts.labelFrom, parts.labelTo)) || parts.target, target: local.id, heading: local.heading, relative: true, position: start + from });
      }
    }
  } });
  return { headings, links, truncated };
}

const yieldToUi = () => new Promise<void>(resolve => setTimeout(resolve, 0));

export async function scanBacklinks(noteId: string, notes: readonly NoteSummary[], read: NavigatorRead, resolve: NoteLinkResolver, signal: AbortSignal): Promise<BacklinkScan | undefined> {
  const result: BacklinkScan = { matches: [], scanned: 0, failed: 0, oversized: 0, limited: false };
  let attempted = 0;
  for (let i = 0; i < notes.length; i++) {
    // Yield even when filtering over a range with no readable notes.
    if (i % 128 === 0) await yieldToUi();
    if (signal.aborted) return;
    const note = notes[i];
    if (note.id === noteId || note.attachment || note.group === 'Files') continue;
    if (attempted === navigatorLimits.sources) { result.limited = true; break; }
    attempted++;
    let source: string;
    try { source = await read(note.id, signal); }
    catch {
      if (signal.aborted) return;
      result.failed++;
      continue;
    }
    // Give close/switch input a chance to abort before parsing or reading again.
    await yieldToUi();
    if (signal.aborted) return;
    if (source.length > navigatorLimits.characters) { result.oversized++; continue; }
    result.scanned++;
    const { links, truncated } = inspectNote(source);
    result.limited ||= truncated;
    let doc: Text | undefined;
    for (const link of links) {
      if (resolve(link.target, note.id, link.relative) !== noteId) continue;
      if (result.matches.length === navigatorLimits.matches) { result.limited = true; return result; }
      doc ??= Text.of(source.split(/\r\n?|\n/));
      result.matches.push({ id: note.id, title: note.title, line: doc.lineAt(link.position).number, position: link.position, label: link.label });
    }
  }
  return signal.aborted ? undefined : result;
}
