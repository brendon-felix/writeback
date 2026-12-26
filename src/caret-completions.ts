import {
  acceptCompletion, autocompletion, completionStatus, moveCompletionSelection,
  pickedCompletion, startCompletion, type CompletionSource,
} from '@codemirror/autocomplete';
import { syntaxTree } from '@codemirror/language';
import { type EditorState, Prec, Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { attachmentMarkup } from './attachment-input';
import { trackAutoPair } from './auto-pair';
import { aliasChoices, linkWithAlias, type AliasMap } from './aliases';
import { frontmatterEnd } from './frontmatter';
import { highlightColor, highlightPalette, isTagName } from './markdown-extras';
import type { NoteSummary, TagCount } from './native';

export type CaretTrigger = { kind: 'link' | 'embed' | 'tag'; from: number; to: number; query: string };
type Choice = { label: string; detail?: string; text: string; type: 'document' | 'file' | 'tag' };
const inWiki = /^(?:Wiki(?:Link|Embed)|IncompleteWikiLink)$/;
const literal = /^(?:InlineCode|FencedCode|CodeBlock|HTMLBlock|HTMLTag|InlineHtmlSpan|Comment|CommentBlock|ObsidianComment|ObsidianCommentBlock|Link|Image|Autolink|URL|MathInline|MathDisplay)$/;
const wikiQuery = /(!?\[\[)([^\[\]#|\p{Cc}]{0,160})$/u;
const tagQuery = /#([\p{L}\p{M}\p{N}\p{S}_/\u200d-]{0,235})$/u;
const tagTail = /^[\p{L}\p{M}\p{N}\p{S}_/\u200d-]+/u;

export function caretTrigger(state: EditorState, pos: number): CaretTrigger | undefined {
  if (state.readOnly || state.selection.ranges.length !== 1 || !state.selection.main.empty || pos < frontmatterEnd(state.doc)) return;
  const line = state.doc.lineAt(pos);
  const cursor = pos - line.from;
  const prefix = line.text.slice(0, cursor);
  const suffix = line.text.slice(cursor);
  const wiki = wikiQuery.exec(prefix);
  const tag = wiki ? null : tagQuery.exec(prefix);
  const match = wiki ?? tag;
  if (!match) return;
  const before = prefix.slice(0, match.index);
  const escaped = (before.match(/\\+$/)?.[0].length ?? 0) % 2 !== 0;
  if (escaped) return;
  if (wiki && /[!\[]$/.test(before)) return;
  if (tag && /[\p{L}\p{M}\p{N}_/#]$/u.test(before)) return;

  const from = line.from + match.index;
  for (let node = syntaxTree(state).resolveInner(from, 1); node; node = node.parent!) {
    if (literal.test(node.name) || (inWiki.test(node.name) && (tag || node.from !== from))) return;
  }
  if (tag) {
    const query = tag[1];
    if (query.startsWith('/') || query.includes('//')) return;
    return { kind: 'tag', from, to: pos + (tagTail.exec(suffix)?.[0].length ?? 0), query };
  }
  // Reuse a single or double closer (e.g. from bracket pairing), but never
  // replace a partial query in the middle of a pre-existing link or label.
  const closer = /^\]{1,2}/.exec(suffix)?.[0];
  if (!closer && /^[^\[\]]+(?:\]|[|#])/.test(suffix)) return;
  return { kind: wiki![1][0] === '!' ? 'embed' : 'link', from, to: pos + (closer?.length ?? 0), query: wiki![2] };
}

export function caretCompletionSource(getChoices: (trigger: CaretTrigger, state: EditorState) => Choice[] | Promise<Choice[]>): CompletionSource {
  return async context => {
    const { state, pos } = context;
    const vim = context.view && getCM(context.view)?.state.vim;
    if (context.view?.composing || (vim && !vim.insertMode)) return null;
    const trigger = caretTrigger(state, pos);
    if (!trigger) return null;
    // Never use an asynchronous result for a different query, even when the
    // edits are only typing. Incomplete tag text is itself visible to the index.
    context.addEventListener('abort', () => {}, { onDocChange: true });
    const choices = await getChoices(trigger, state);
    if (context.aborted || !choices.length) return null;
    return {
      from: pos, to: pos, filter: false, // CodeMirror anchors the tooltip at `from`.
      options: choices.map(({ label, detail, text, type }) => ({
        label, detail, type,
        apply(view, completion) {
          const head = view.state.selection.main.head;
          const current = caretTrigger(view.state, head);
          if (!current || current.kind !== trigger.kind || current.query !== trigger.query) return;
          const { from, to } = current;
          // Keep the existing brackets in the document so their pairing
          // survives choosing a file, and replace only the actual query.
          const old = view.state.sliceDoc(from, to);
          let left = 0, right = 0;
          while (left < old.length && left < text.length && old[left] === text[left]) left++;
          while (right < old.length - left && right < text.length - left && old.at(-1 - right) === text.at(-1 - right)) right++;
          view.dispatch({ changes: { from: from + left, to: to - right, insert: text.slice(left, text.length - right) }, selection: { anchor: from + text.length },
            annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')], scrollIntoView: true });
        },
      })),
    };
  };
}

/** An `==` opener just before the caret, or a selection that `==` marks wrap. */
function highlightTrigger(state: EditorState) {
  if (state.readOnly || state.selection.ranges.length !== 1) return;
  const { from: start, to: finish, empty } = state.selection.main;
  const line = state.doc.lineAt(start);
  const from = start - 2;
  if (finish > line.to || from < line.from || state.sliceDoc(from, start) !== '==' || from < frontmatterEnd(state.doc)) return;
  const before = state.sliceDoc(line.from, from);
  if (before.endsWith('=') || (before.match(/\\+$/)?.[0].length ?? 0) % 2) return;
  const after = state.sliceDoc(finish, line.to);
  const paired = after.startsWith('==');
  if (after.startsWith('===') || (after.startsWith('=') && !paired) || (!empty && !paired)) return;
  if (highlightColor(state.sliceDoc(start, line.to)).length) return;
  for (let node = syntaxTree(state).resolveInner(from, 1); node; node = node.parent!) {
    if (literal.test(node.name) || inWiki.test(node.name) || (node.name === 'ObsidianHighlight' && node.from !== from)) return;
  }
  // Text after the caret is what's being highlighted, so its closer comes later.
  return { from, start, close: !after.trim() };
}

const highlightChoices = [{ color: 'default', label: 'Default', emoji: '' }, ...highlightPalette];
const highlightCompletion: CompletionSource = ({ state, pos, view }) => {
  const vim = view && getCM(view)?.state.vim;
  if (view?.composing || (vim && !vim.insertMode) || !highlightTrigger(state)) return null;
  return {
    from: pos, to: pos, filter: false,
    options: highlightChoices.map(({ label, emoji, color }) => ({
      label, type: `highlight-${color}`,
      apply(view, completion) {
        const trigger = highlightTrigger(view.state);
        if (!trigger) return;
        const { from, start, close } = trigger;
        const { anchor, head } = view.state.selection.main;
        view.dispatch({
          // Inserting between the marks leaves an existing auto-pair intact.
          changes: { from: start, insert: emoji + (close ? '==' : '') },
          effects: close ? trackAutoPair({ at: from, text: '==' }, { at: start + emoji.length, text: '==' }) : undefined,
          selection: { anchor: anchor + emoji.length, head: head + emoji.length },
          annotations: [pickedCompletion.of(completion), Transaction.userEvent.of('input.complete')],
          scrollIntoView: true,
        });
      },
    })),
  };
};

export function caretCompletions(source?: CompletionSource, highlights = true) {
  return [
    autocompletion({ override: [...(highlights ? [highlightCompletion] : []), ...(source ? [source] : [])], defaultKeymap: false, activateOnTypingDelay: 40,
      interactionDelay: 0, maxRenderedOptions: 8, tooltipClass: () => 'wb-caret-completions' }),
    Prec.highest(EditorView.domEventHandlers({
      keydown(event, view) {
        if (event.isComposing || view.composing || event.altKey || event.metaKey || event.shiftKey) return false;
        if (event.ctrlKey) {
          const head = view.state.selection.main.head;
          return event.code === 'Space' && !!(highlights && highlightTrigger(view.state) || source && caretTrigger(view.state, head)) && startCompletion(view);
        }
        if (event.key === 'ArrowDown') return moveCompletionSelection(true)(view);
        if (event.key === 'ArrowUp') return moveCompletionSelection(false)(view);
        if (event.key === 'Enter' || event.key === 'Tab') return acceptCompletion(view);
        return false;
      },
    })),
    ViewPlugin.define(view => {
      let destroyed = false;
      return {
        update(update) {
          // With an empty range at the caret, CodeMirror treats any backspace
          // as leaving the completion range. Re-query if the opener survives.
          if (completionStatus(update.startState) === null || completionStatus(update.state) !== null ||
            !update.transactions.some(tr => tr.docChanged && tr.isUserEvent('delete.backward'))) return;
          const { state } = update;
          if (!source || !caretTrigger(state, state.selection.main.head)) return;
          queueMicrotask(() => { if (!destroyed && view.state === state && view.hasFocus) startCompletion(view); });
        },
        destroy() { destroyed = true; },
      };
    }),
  ];
}

type NoteCatalog = {
  notes: NoteSummary[]; recent: string[]; aliases: AliasMap; source: string;
  vaultPath(note: NoteSummary): string | undefined;
  resolve(target: string, source: string): string | undefined;
  fallback(note: NoteSummary): string;
};

export function caretNoteChoices(kind: 'link' | 'embed', query: string, catalog: NoteCatalog): Choice[] {
  const { aliases, source, vaultPath, fallback, resolve } = catalog;
  const recent = new Map(catalog.recent.map((id, rank) => [id, rank]));
  const notes = catalog.notes.filter(note => note.id !== source && note.group !== 'Files' && (!note.attachment || (kind === 'embed' && !note.generic && vaultPath(note))));
  notes.sort((a, b) => (recent.get(a.id) ?? Infinity) - (recent.get(b.id) ?? Infinity) || a.title.localeCompare(b.title));
  return aliasChoices(notes, aliases, query, true, 50).flatMap(({ note, alias }): Choice[] => {
    const path = vaultPath(note);
    let text: string | undefined;
    if (note.attachment && path) text = attachmentMarkup(path);
    else {
      if (alias) text = linkWithAlias(note, alias, source, resolve);
      else {
        const stem = path?.replace(/\.(?:md|markdown)$/i, '');
        const target = stem && [stem.split('/').at(-1)!, stem, `/${stem}`, `/${path}`].find(candidate =>
          !!candidate && candidate === candidate.trim() && !/[#\[\]|\p{Cc}]/u.test(candidate) && resolve(candidate, source) === note.id);
        text = target ? `[[${target}]]` : fallback(note);
      }
      if (text && kind === 'embed') text = `!${text}`;
    }
    if (!text) return [];
    return [{ label: alias ?? note.title, detail: alias ? `↪ ${path ?? note.title}` : path !== note.title ? path : undefined,
      type: note.attachment ? 'file' : 'document', text }];
  }).slice(0, 35);
}

export function caretTagChoices(tags: TagCount[], query: string): Choice[] {
  const needle = query.toLowerCase();
  const score = (name: string) => name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(`/${needle}`) ? 2 : 3;
  return tags.filter(tag => isTagName(tag.name) && tag.name.toLowerCase().includes(needle))
    .sort((a, b) => score(a.name.toLowerCase()) - score(b.name.toLowerCase()) || b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 35).map(({ name }) => ({ label: `#${name}`, type: 'tag', text: `#${name}` }));
}
