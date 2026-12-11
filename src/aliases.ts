import { syntaxTree } from '@codemirror/language';
import type { CompletionSource } from '@codemirror/autocomplete';
import { Transaction } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import type { NoteSummary } from './native';
import type { wikiResolver } from './wiki-links';
import { frontmatterEnd } from './frontmatter';
import { propertyBlock } from './properties';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';

export type AliasChoice = { note: NoteSummary; alias?: string };
export type AliasMap = ReadonlyMap<string, readonly string[]>;
const unsafeLabel = /[\[\]|\p{Cc}]/u;

export function aliasesIn(source: string) {
  const block = propertyBlock(source);
  if (!block) return [];
  let document: ReturnType<typeof parseDocument>;
  try { document = parseDocument(source.slice(block.start, block.close), { stringKeys: true }); }
  catch { return []; }
  if (document.errors.length || !isMap(document.contents)) return [];
  const aliases = document.contents.items.find(({ key }) => isScalar(key) && typeof key.value === 'string' && key.value.toLowerCase() === 'aliases')?.value;
  const seen = new Set<string>();
  return isSeq(aliases) ? aliases.items.flatMap(value => {
    if (!isScalar(value) || typeof value.value !== 'string') return [];
    const alias = value.value.trim();
    const key = alias.toLowerCase();
    if (!alias || Array.from(alias).length > 160 || unsafeLabel.test(alias) || seen.has(key)) return [];
    seen.add(key);
    return [alias];
  }).slice(0, 48) : [];
}

export function aliasChoices(notes: NoteSummary[], aliases: AliasMap, query: string, linking: boolean, limit = 150): AliasChoice[] {
  const needle = query.trim().toLowerCase();
  const rows: { score: number; choice: AliasChoice }[] = [];
  for (const note of notes) {
    const title = note.title.toLowerCase();
    if (`${title} ${note.group} ${note.path ?? ''}`.toLowerCase().includes(needle)) {
      rows.push({ score: title === needle ? 0 : title.startsWith(needle) ? 2 : 4, choice: { note } });
    }
    if (!needle) continue;
    const matches = (aliases.get(note.id) ?? []).filter(alias => alias.toLowerCase().includes(needle));
    for (const alias of linking ? matches : matches.sort((a, b) => Number(b.toLowerCase() === needle) - Number(a.toLowerCase() === needle)).slice(0, 1)) {
      if (!linking && rows.at(-1)?.choice.note === note && title === needle) continue;
      if (!linking && rows.at(-1)?.choice.note === note) rows.pop();
      const lower = alias.toLowerCase();
      rows.push({ score: lower === needle ? 1 : lower.startsWith(needle) ? 3 : 5, choice: { note, alias } });
    }
  }
  return rows.sort((a, b) => a.score - b.score).slice(0, limit).map(row => row.choice);
}

export function linkWithAlias(note: NoteSummary, alias: string, source: string, resolve: ReturnType<typeof wikiResolver>) {
  if (!alias.trim() || unsafeLabel.test(alias)) return undefined;
  const path = note.path;
  if (path && (unsafeLabel.test(path) || path.includes('#'))) return undefined;
  const stem = path?.replace(/\.(?:md|markdown)$/i, '');
  const basename = stem?.split('/').at(-1);
  const short = basename && resolve(basename, '') === note.id ? [basename] : [];
  const candidates = path && stem ? [...short, stem, path, `/${stem}`, `/${path}`] : [note.id];
  const target = candidates.find(candidate => !unsafeLabel.test(candidate) && !candidate.includes('#') && resolve(candidate, source) === note.id);
  return target ? `[[${target}|${alias}]]` : undefined;
}

export function wikilinkCompletion(getChoices: (query: string) => Promise<AliasChoice[]>, makeLink: (choice: AliasChoice) => string | undefined): CompletionSource {
  return async context => {
    const { state, pos } = context;
    if (state.readOnly || pos < frontmatterEnd(state.doc)) return null;
    const line = state.doc.lineAt(pos);
    const prefix = line.text.slice(0, pos - line.from);
    const match = /(?<!!)(?<!\\)\[\[([^\[\]#|]{0,160})$/u.exec(prefix);
    if (!match || (!context.explicit && !match[1].trim()) || state.selection.ranges.length !== 1) return null;
    for (let node = syntaxTree(state).resolveInner(pos, -1); node; node = node.parent!) {
      if (/^(?:InlineCode|FencedCode|CodeBlock|HTMLBlock|InlineHtmlSpan|Comment|CommentBlock|ObsidianComment|ObsidianCommentBlock|Link|Image)$/.test(node.name)) return null;
    }
    const from = line.from + match.index;
    const suffix = line.text.slice(pos - line.from);
    // Do not change part of an existing completed link or its label.
    if (!suffix.startsWith(']]') && /^[^\[\]\n]*(?:\]\]|[|#])/.test(suffix)) return null;
    const choices = await getChoices(match[1]);
    if (context.aborted) return null;
    const options = choices.flatMap(choice => {
      const text = makeLink(choice);
      if (!text) return [];
      return [{ label: choice.alias ?? choice.note.title, detail: choice.alias ? `↪ ${choice.note.path ?? choice.note.title}` : choice.note.path,
        apply(view: EditorView, _completion: unknown, from: number, to: number) {
          const close = view.state.doc.sliceString(to, to + 2) === ']]' ? 2 : 0;
          view.dispatch({ changes: { from, to: to + close, insert: text }, selection: { anchor: from + text.length }, annotations: Transaction.userEvent.of('input.complete') });
        } }];
    });
    return options.length ? { from, to: pos, options, filter: false } : null;
  };
}
