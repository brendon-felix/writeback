import { foldable, foldEffect, syntaxTree, unfoldEffect } from '@codemirror/language';
import { decorateList, foldToggle } from './lists';
import { TaskCheckbox } from './tasks';
import { codeHover, codeHoverEvents, decorateCode } from './code-preview';
import { frontmatterBlockEnd, frontmatterEnd, frontmatterPreview, frontmatterReplacement, hiddenFrontmatter } from './frontmatter';
import { PropertiesWidget, propertyControls, propertyDisplay, propertyDraft, propertyTypes } from './property-preview';
import { calloutState, decorateCallout, type CalloutLine } from './callouts';
import { completeHtmlBlock, decodeEntity, renderSafeHtml, webLink } from './html-preview';
import { displayMathSource, highlightColor } from './markdown-extras';
import { externalImageLink, imageSpec, loadVaultImage, VaultImageWidget } from './image-preview';
import { inlineFootnoteElement, inMarkdownLink, linkParts, mathElement, previewLimit, referenceKey, relativeLink, RenderedWidget, tableElement, tagAttributes, wikiTarget } from './preview-widgets';
import { unresolvedWiki, wikiContext } from './wiki-links';
import { embedRevisions, NoteEmbedWidget, renderNoteEmbed } from './note-embed';
import { attachmentSpec, AttachmentWidget } from './attachment-preview';
import { attachmentTab } from './attachment-tab';
import { iframeEmbed, providerEmbed, webEmbedElement } from './web-embed';
import { EditableTable } from './table-editor';
import { readTable } from './table-model';
import { caretParked, editingRanges } from './note-caret';
import { inlineCodeBackground } from './selection';
import { fenceContent, runEmbeddedQuery } from './fenced-embeds';
import type { Extension } from '@codemirror/state';
import { EditorSelection, EditorState, StateField } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { MarkdownConfig } from '@lezer/markdown';

export const wikiMarkdown: MarkdownConfig = {
  defineNodes: ['WikiLink', 'WikiEmbed', 'IncompleteWikiLink'],
  parseInline: [{
    name: 'WikiLink', before: 'Link',
    parse(cx, next, from) {
      const embed = next === 33;
      const start = from + (embed ? 1 : 0);
      if (cx.char(start) !== 91 || cx.char(start + 1) !== 91 || (!embed && cx.char(from - 1) === 33)) return -1;
      const incomplete = (to: number) => cx.addElement(cx.elt('IncompleteWikiLink', from, to));
      for (let pos = start + 2; pos < cx.end; pos++) {
        const char = cx.char(pos);
        if (char === 10 || char === 13 || char === 91) return incomplete(pos);
        if (char === 93) {
          if (cx.char(pos + 1) !== 93) return incomplete(pos + 1);
          if (pos === start + 2) return incomplete(pos + 2);
          return cx.addElement(cx.elt(embed ? 'WikiEmbed' : 'WikiLink', from, pos + 2));
        }
      }
      return incomplete(cx.end);
    },
  }],
};

export function wikiParts(state: EditorState, from: number, to: number) {
  const inner = state.doc.sliceString(from + 2, to - 2);
  const { id, heading, pipe, incomplete } = wikiTarget(inner);
  return { id, heading, incomplete, labelFrom: from + 2 + (pipe < 0 ? 0 : pipe + 1), labelTo: to - 2 };
}

export function linkAt(state: EditorState, position: number) {
  if (position < frontmatterEnd(state.doc)) return;
  let match: { id: string; heading?: string; relative?: boolean; inNewTab?: boolean } | undefined;
  const text = (from: number, to: number) => state.doc.sliceString(from, to);
  syntaxTree(state).iterate({ from: position, to: position, enter({ name, from, to, node }) {
    if (position < from || position > to) return;
    if (name === 'WikiLink' || name === 'WikiEmbed') {
      const embed = name === 'WikiEmbed';
      const { id, heading, incomplete } = wikiParts(state, from + (embed ? 1 : 0), to);
      if (!incomplete && (id || heading)) match = { id, heading, relative: false, inNewTab: embed || !!attachmentTab(id) };
    } else if (name === 'Link' || name === 'Image') {
      const parts = linkParts(node, text, node.getChild('URL') ? undefined : noteMetadata(state).linkReferences);
      const link = parts && relativeLink(parts.target);
      if (link?.id && attachmentTab(link.id)) match = { ...link, relative: true, inNewTab: true };
    }
  } });
  return match;
}

const unresolvedSource = Decoration.mark({ class: 'wb-wiki-source wb-wiki-unresolved' });

function sourceDecorations(state: EditorState) {
  const context = state.facet(wikiContext);
  const propertiesEnd = frontmatterEnd(state.doc);
  const result: Range<Decoration>[] = [];
  syntaxTree(state).iterate({ enter({ name, from, to, node }) {
    if (name === 'ObsidianTag' && from >= propertiesEnd && !inMarkdownLink(node)) {
      result.push(Decoration.mark({ class: 'wb-tag', attributes: tagAttributes(state.doc.sliceString(from + 1, to)) }).range(from, to));
    }
    if (name === 'IncompleteWikiLink') result.push(unresolvedSource.range(from, to));
    if (name === 'WikiLink') {
      const link = wikiParts(state, from, to);
      if (link.incomplete || unresolvedWiki(context, link.id)) result.push(unresolvedSource.range(from, to));
    }
  } });
  return Decoration.set(result, true);
}

function wikiContextChanged(start: EditorState, state: EditorState) {
  return start.facet(wikiContext) !== state.facet(wikiContext);
}

export const sourceLinkPreview = StateField.define<DecorationSet>({
  create: sourceDecorations,
  update(value, tr) {
    return tr.docChanged || syntaxTree(tr.startState) !== syntaxTree(tr.state) || wikiContextChanged(tr.startState, tr.state)
      ? sourceDecorations(tr.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

type NoteMetadata = { footnotes: Map<string, { at: number; number: number }>; inlineFootnotes: Map<number, number>; linkReferences: Map<string, string> };
const metadataCache = new WeakMap<ReturnType<typeof syntaxTree>, NoteMetadata>();
const label = (source: string) => /^\[\^([^\]]+)\]/.exec(source)?.[1]?.toLowerCase() ?? '';

function noteMetadata(state: EditorState): NoteMetadata {
  const tree = syntaxTree(state);
  const cached = metadataCache.get(tree);
  if (cached) return cached;
  const footnotes = new Map<string, { at: number; number: number }>();
  const refs: (string | number)[] = [];
  const inlineFootnotes = new Map<number, number>();
  const linkReferences = new Map<string, string>();
  const propertiesEnd = state.facet(hiddenFrontmatter) || (state.facet(propertyDisplay) === 'source' ? frontmatterEnd(state.doc) : 0);
  const text = (from: number, to: number) => state.doc.sliceString(from, to);
  tree.iterate({ enter(node) {
    if (node.from < propertiesEnd && node.name !== 'Document') return false;
    if (node.name === 'FootnoteDefinition') {
      const marker = node.node.getChild('FootnoteMark')!;
      const id = label(text(marker.from, marker.to));
      if (!footnotes.has(id)) footnotes.set(id, { at: marker.from, number: 0 });
    } else if (node.name === 'FootnoteReference') refs.push(label(text(node.from, node.to)));
    else if (node.name === 'InlineFootnote') { refs.push(node.from); return false; }
    else if (node.name === 'LinkReference') {
      const marker = node.node.getChild('LinkLabel');
      const url = node.node.getChild('URL');
      if (marker && url) {
        const key = referenceKey(text(marker.from, marker.to));
        if (!linkReferences.has(key)) linkReferences.set(key, text(url.from, url.to));
      }
    }
  } });
  let number = 1;
  for (const id of refs) {
    if (typeof id === 'number') inlineFootnotes.set(id, number++);
    else {
      const note = footnotes.get(id);
      if (note && !note.number) note.number = number++;
    }
  }
  for (const note of footnotes.values()) if (!note.number) note.number = number++;
  const result = { footnotes, inlineFootnotes, linkReferences };
  metadataCache.set(tree, result);
  return result;
}

const inline: Record<string, { className: string; marker: string }> = {
  StrongEmphasis: { className: 'wb-strong', marker: 'EmphasisMark' },
  Emphasis: { className: 'wb-emphasis', marker: 'EmphasisMark' },
  InlineCode: { className: 'wb-inline-code wb-inline-code-mark', marker: 'CodeMark' },
  Strikethrough: { className: 'wb-strike', marker: 'StrikethroughMark' },
};

export function previewDecorations(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const hidden = state.facet(hiddenFrontmatter);
  const propertiesEnd = hidden || (state.facet(propertyDisplay) === 'source' ? frontmatterEnd(state.doc) : 0);
  const actions = state.facet(propertyControls);
  const draft = state.field(propertyDraft, false) ?? null;
  const showRows = !!hidden && state.facet(propertyDisplay) === 'visible';
  const properties = actions && !state.readOnly && (showRows || draft)
    ? new PropertiesWidget(state.doc.sliceString(0, hidden || propertiesEnd || 64_001), state.facet(propertyTypes), actions, draft, showRows)
    : undefined;
  if (hidden) {
    const replacement = properties ? Decoration.replace({ block: true, inclusive: false, widget: properties }) : frontmatterReplacement;
    decorations.push(replacement.range(0, frontmatterBlockEnd(state.doc, hidden)));
  } else if (properties) {
    decorations.push(Decoration.widget({ block: true, side: -1, widget: properties }).range(0));
  }
  const ranges = editingRanges(state);
  const touched = (from: number, to: number) => ranges.some((range) => range.from <= to && range.to >= from);
  const hide = (from: number, to: number) => { if (to > from) decorations.push(Decoration.replace({}).range(from, to)); };
  const mark = (from: number, to: number, cls: string, attributes?: Record<string, string>) => {
    if (to > from) decorations.push(Decoration.mark({ class: cls, attributes }).range(from, to));
  };
  const lineStyle = (at: number, cls: string) => decorations.push(Decoration.line({ class: cls }).range(state.doc.lineAt(at).from));
  const text = (from: number, to: number) => state.doc.sliceString(from, to);
  const calloutLines = new Map<number, CalloutLine>();
  const calloutSkins = new Map<string, string>();
  const calloutAttributes = ({ kind, parents, head, end }: CalloutLine) => {
    const key = `${kind}:${parents.join(',')}`;
    let style = calloutSkins.get(key);
    if (!style) {
      style = `--wb-callout-depth:${parents.length};--wb-callout-color:var(--wb-callout-${kind}-tone)`;
      if (parents.length) {
        const gutters = parents.flatMap((parent, i) => {
          const tint = `color-mix(in srgb, var(--wb-callout-${parent}-tone) var(--wb-callout-tint), transparent)`;
          const offset = `${i} * var(--wb-callout-step)`;
          return [`calc(${offset})`, `calc(100% - ${offset})`].map(x =>
            `linear-gradient(${tint}, ${tint}) ${x} 0 / var(--wb-callout-step) 100% no-repeat`);
        });
        style += `;--wb-callout-gutters:${gutters.join(',')}`;
      }
      calloutSkins.set(key, style);
    }
    return {
      class: `wb-callout wb-callout-${kind}${parents.length ? ' wb-callout-nested' : ''}${head ? ' wb-callout-head' : ''}${end ? ' wb-callout-end' : ''}`,
      'data-callout': kind,
      style,
    };
  };
  const calloutBlock = (from: number, to: number) => {
    const first = state.doc.lineAt(from), last = state.doc.lineAt(to);
    const skin = calloutLines.get(first.number);
    // Include the quote prefix and trailing whitespace in whole-line block
    // replacements so CodeMirror doesn't leave separate empty text lines.
    if (skin && !skin.head && /^[\t ]*(?:>[\t ]*)+$/.test(text(first.from, from)) && !text(to, last.to).trim()) {
      return { from: first.from, to: last.to, skin: { ...skin, end: !!calloutLines.get(last.number)?.end } };
    }
  };
  const blockTouched = (from: number, to: number) => {
    const block = calloutBlock(from, to);
    return block ? touched(block.from, block.to) : touched(from, to);
  };
  const widget = (from: number, to: number, kind: string, render: RenderedWidget['render'], block = false, source = text(from, to), renderKey?: readonly unknown[]) => {
    const callout = block ? calloutBlock(from, to) : undefined;
    const attributes = callout && calloutAttributes(callout.skin);
    decorations.push(Decoration.replace({ widget: new RenderedWidget(kind, from, source, render, block, renderKey, attributes), block, inclusive: !!callout })
      .range(callout?.from ?? from, callout?.to ?? to));
  };
  const quoteEnd = (to: number) => to + (/^[\t ]$/.test(text(to, to + 1)) ? 1 : 0);
  const hideQuoteMark = (from: number, to: number) => {
    const line = state.doc.lineAt(from);
    if (!touched(from, line.to)) hide(from, calloutLines.has(line.number) ? quoteEnd(to) : to);
  };
  const tree = syntaxTree(state);
  const { footnotes, inlineFootnotes, linkReferences } = noteMetadata(state);
  let embeds = 0, attachments = 0, fencedEmbeds = 0;
  const revisions = state.field(embedRevisions, false);
  const context = state.facet(wikiContext);
  const calloutPrefixes: { from: number; to: number }[] = [];
  const collapsedCallouts: { from: number; to: number }[] = [];

  tree.iterate({ enter(node) {
    const { from, to, name } = node;
    if (name !== 'Document' && from < propertiesEnd) return false;
    if (calloutPrefixes.some(range => from >= range.from && to <= range.to) || collapsedCallouts.some(range => from >= range.from && to <= range.to)) return false;
    if (name === 'Blockquote') {
      const callout = decorateCallout(state, node.node, decorations, calloutLines, touched);
      if (callout?.mark !== undefined && callout.mark >= 0) calloutPrefixes.push({ from: callout.mark, to: callout.prefixEnd });
      if (callout?.collapsed) collapsedCallouts.push(callout.collapsed);
    }
    if (name === 'ListItem') decorateList(state, node.node, decorations);
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(name)) {
      const section = foldable(state, state.doc.lineAt(from).from, state.doc.lineAt(to).to);
      if (section) decorations.push(foldToggle(state, section, from, 'heading'));
    }
    if (name === 'FencedCode') {
      const info = node.node.getChild('CodeInfo');
      const kind = info && text(info.from, info.to).trim().toLowerCase();
      const run = state.facet(runEmbeddedQuery);
      if ((kind === 'mermaid' || (kind === 'query' && run)) && !blockTouched(from, to) && fencedEmbeds < 12) {
        const marks = node.node.getChildren('CodeMark');
        const source = node.node.getChildren('CodeText').map(part => text(part.from, part.to)).join('\n').trim();
        if (marks.length === 2 && source && source.length <= (kind === 'query' ? 1000 : 24_000)) {
          widget(from, to, kind, (doc, view) => fenceContent(doc, kind, source, () => view.requestMeasure(), run, context?.source), true, text(from, to), [kind === 'query' ? context : undefined]);
          fencedEmbeds++;
          return false;
        }
      }
      decorateCode(state, node.node, decorations);
    }
    if (name === 'FencedCode' || name === 'CodeBlock') {
      if (name === 'CodeBlock') {
        for (let i = state.doc.lineAt(from).number; i <= state.doc.lineAt(to).number; i++) lineStyle(state.doc.line(i).from, 'wb-code-line');
      }
      for (const quote of node.node.getChildren('QuoteMark')) {
        if (calloutLines.has(state.doc.lineAt(quote.from).number)) hideQuoteMark(quote.from, quote.to);
      }
      return false;
    }
    if (name === 'MathInline' || name === 'MathDisplay') {
      const block = name === 'MathDisplay';
      const latex = block ? displayMathSource(node.node, text) : text(from + 1, to - 1);
      if (!touched(from, to) && latex) widget(from, to, 'math', doc => mathElement(doc, latex, block), block);
      return false;
    }
    if (name === 'Image' || name === 'WikiEmbed') {
      if (!blockTouched(from, to)) {
        const standalone = state.doc.lineAt(from).text.trim() === text(from, to) || !!calloutBlock(from, to);
        const parts = name === 'Image' ? linkParts(node.node, text, linkReferences) : undefined;
        const raw = name === 'WikiEmbed' ? text(from + 3, to - 2).replace(/\\\|/g, '|') : '';
        const pipe = raw.indexOf('|');
        const rawPath = parts?.target ?? (pipe < 0 ? raw : raw.slice(0, pipe));
        const info = parts ? text(parts.labelFrom, parts.labelTo) : pipe < 0 ? '' : raw.slice(pipe + 1);
        const web = parts && providerEmbed(rawPath, info);
        if (web) {
          widget(from, to, 'page', (doc, view) => webEmbedElement(doc, web, () => view.requestMeasure()), standalone);
          return false;
        }
        const image = imageSpec(rawPath, info, name === 'WikiEmbed');
        if (image?.path && image.mime && state.facet(loadVaultImage)) {
          decorations.push(Decoration.replace({ widget: new VaultImageWidget(image, from) }).range(from, to));
          return false;
        } else if (image?.remote) {
          const { remote, label } = image;
          widget(from, to, 'external-image', doc => externalImageLink(doc, remote, label));
        } else if (!image) {
          const attachment = attachmentSpec(rawPath, info, name === 'WikiEmbed');
          if (attachment && state.facet(loadVaultImage) && attachments < 4) {
            // Block-styled previews still need an editable line in the height map.
            decorations.push(Decoration.replace({ widget: new AttachmentWidget(attachment, from, standalone) }).range(from, to));
            attachments++;
            return false;
          }
        }
        if (!image && name === 'WikiEmbed' && context && state.facet(renderNoteEmbed) && embeds < 24) {
          const { id: target, heading, incomplete } = wikiTarget(raw);
          const id = context.resolve(target, context.source);
          // Unsupported file embeds stay as source rather than pretending to be notes.
          if (!incomplete && (id || !/\.(?!md$|markdown$)[a-z\d]{2,6}$/i.test(target))) {
            const caption = pipe < 0 ? raw : raw.slice(pipe + 1).trim();
            const spec = { id, heading, caption, context, from, revision: id ? revisions?.get(id) : undefined, sameNoteDoc: id === context.source ? state.doc : undefined };
            decorations.push(Decoration.replace({ widget: new NoteEmbedWidget(spec) }).range(from, to));
            embeds++;
            return false;
          }
        }
      }
      if (name === 'WikiEmbed') mark(from, to, 'wb-wiki-source');
      return false;
    }
    if (name === 'HTMLBlock' || name === 'InlineHtmlSpan') {
      const block = name === 'HTMLBlock';
      if (!(block ? blockTouched(from, to) : touched(from, to)) && to - from <= previewLimit) {
        let source = text(from, to);
        if (block && calloutBlock(from, to)) {
          // The parser exposes continuation quote markers inside HTML blocks.
          // Remove just those markers, not literal `>` characters in the HTML.
          let start = from;
          const parts = [];
          for (const quote of node.node.getChildren('QuoteMark')) {
            parts.push(text(start, quote.from));
            start = quoteEnd(quote.to);
          }
          parts.push(text(start, to));
          source = parts.join('');
        }
        if (block && !completeHtmlBlock(source)) return false;
        widget(from, to, 'html', (doc, view) => renderSafeHtml(doc, source, {
          noteFormatting: true,
          previewFrame(element) {
            const spec = iframeEmbed(element);
            return spec && webEmbedElement(doc, spec, () => view.requestMeasure());
          },
        }), block, source);
      }
      return false;
    }
    if (name === 'HorizontalRule') {
      // Retain a real editor line so arrowing onto the rule reveals its source.
      if (!blockTouched(from, to)) widget(from, to, 'divider', doc => doc.createElement('hr'), !calloutBlock(from, to));
      return false;
    }
    if (name === 'Table' && to - from <= previewLimit && node.node.getChildren('TableRow').length < 400) {
      const table = node.node;
      const source = text(from, to);
      // Nested tables carry quote/list prefixes; do not rewrite those as
      // top-level Markdown. Lossy or oversized tables keep the source fallback.
      const model = !state.readOnly && table.parent?.name === 'Document' && readTable(source);
      if (model && model.alignments.length <= 100) {
        decorations.push(Decoration.replace({ block: true, inclusive: false,
          widget: new EditableTable(table, source, model, linkReferences, context) }).range(from, to));
        return false;
      }
      if (!blockTouched(from, to)) {
        widget(from, to, 'table', doc => tableElement(doc, table, text, linkReferences, context), true, source, [linkReferences.size ? linkReferences : undefined, context]);
        return false;
      }
    }
    if (['ObsidianComment', 'ObsidianCommentBlock', 'Comment', 'CommentBlock', 'BlockId', 'LinkReference'].includes(name)) {
      if (!touched(from, to)) {
        if (state.doc.lineAt(from).number === state.doc.lineAt(to).number) hide(from, to);
        else decorations.push(Decoration.replace({ block: true, inclusive: false }).range(from, to));
      } else mark(from, to, 'wb-comment-source');
      return false;
    }
    if (name === 'InlineFootnote') {
      const number = inlineFootnotes.get(from);
      if (number && !touched(from, to)) {
        const rendered = node.node;
        widget(from, to, 'inline-footnote', doc => inlineFootnoteElement(doc, rendered, text, linkReferences, number, context), false, text(from, to), [number, linkReferences, context]);
        return false;
      }
    }
    if (name === 'FootnoteReference') {
      const note = footnotes.get(label(text(from, to)));
      if (!touched(from, to) && note) {
        widget(from, to, 'footnote', (doc, view) => {
          const button = doc.createElement('button');
          button.type = 'button';
          button.textContent = String(note.number);
          button.setAttribute('aria-label', `Go to footnote ${note.number}`);
          button.addEventListener('mousedown', event => { if (event.button === 0) event.preventDefault(); });
          button.addEventListener('click', () => {
            view.dispatch({ selection: { anchor: note.at }, effects: EditorView.scrollIntoView(note.at, { y: 'center' }) });
            view.focus();
          });
          return button;
        }, false, `${text(from, to)}:${note.at}:${note.number}`);
      }
      return false;
    }
    if (name === 'FootnoteMark') {
      lineStyle(from, 'wb-footnote-definition');
      const note = footnotes.get(label(text(from, to)));
      if (!touched(from, to) && note) widget(from, to, 'footnote-label', doc => doc.createTextNode(`${note.number}. `), false, String(note.number));
      return false;
    }
    if (name === 'ObsidianTag') {
      if (!inMarkdownLink(node.node)) {
        mark(from, to, 'wb-tag', tagAttributes(text(from + 1, to)));
      }
      return false;
    }
    if (name === 'ObsidianHighlight') {
      const delimiters = node.node.getChildren('HighlightMark');
      const color = highlightColor(text(delimiters[0].to, delimiters.at(-1)!.from));
      mark(from, to, `wb-highlight${color.color ? ` wb-highlight-${color.color}` : ''}`);
      if (!touched(from, to)) {
        for (const delimiter of delimiters) hide(delimiter.from, delimiter.to);
        hide(delimiters[0].to, delimiters[0].to + color.length);
      }
    }
    if (name === 'Escape' || name === 'HardBreak') {
      if (!touched(from, to)) hide(from, name === 'Escape' ? from + 1 : Math.min(to, state.doc.lineAt(from).to));
      return false;
    }
    if (name === 'Entity') {
      if (!touched(from, to)) widget(from, to, 'entity', doc => doc.createTextNode(decodeEntity(doc, text(from, to))));
      return false;
    }
    if (name === 'URL' && !['Link', 'Autolink', 'Image', 'LinkReference'].includes(node.node.parent?.name ?? '')) {
      const url = webLink(text(from, to));
      if (url && !touched(from, to)) mark(from, to, 'wb-web-link', { role: 'link', tabindex: '0', 'data-web-link': url, title: url });
    }
    if (name === 'Link' || name === 'Autolink') {
      const parts = linkParts(node.node, text, linkReferences);
      if (parts && !touched(from, to)) {
        const url = webLink(parts.target);
        const local = !url && relativeLink(parts.target);
        if (url || local) {
          hide(from, parts.labelFrom);
          hide(parts.labelTo, to);
          mark(parts.labelFrom, parts.labelTo, url ? 'wb-web-link' : 'wb-wiki', url
            ? { role: 'link', tabindex: '0', 'data-web-link': url, title: url }
            : { role: 'link', tabindex: '0', 'data-note': local && local.id || '', 'data-heading': local && local.heading || '', 'data-relative': '' });
        }
      }
    }
    if (name === 'IncompleteWikiLink') {
      decorations.push(unresolvedSource.range(from, to));
      return false;
    }
    if (name === 'WikiLink') {
      const { id, heading, incomplete, labelFrom, labelTo } = wikiParts(state, from, to);
      const missing = incomplete || unresolvedWiki(context, id);
      if (!incomplete && !touched(from, to)) {
        hide(from, labelFrom);
        hide(labelTo, to);
        mark(labelFrom, labelTo, missing ? 'wb-wiki wb-wiki-unresolved' : 'wb-wiki', { role: 'link', tabindex: '0', 'data-note': id, 'data-heading': heading ?? '', title: missing ? 'Linked note not found' : 'Open linked note' });
      } else mark(from, to, missing ? 'wb-wiki-source wb-wiki-unresolved' : 'wb-wiki-source');
      return false;
    }
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(name)) {
      lineStyle(from, `wb-heading wb-h${name.at(-1)}`);
      if (name.startsWith('ATX') && !touched(from, to)) {
        for (const child of node.node.getChildren('HeaderMark')) {
          let end = child.to;
          if (child.from === from) while (end < to && /[\t ]/.test(state.doc.sliceString(end, end + 1))) end++;
          hide(child.from, end);
        }
      }
    } else if (Object.hasOwn(inline, name)) {
      const { className, marker } = inline[name];
      mark(from, to, className);
      if (!touched(from, to)) for (const delimiter of node.node.getChildren(marker)) hide(delimiter.from, delimiter.to);
    } else if (name === 'TaskMarker' && !touched(from, to)) {
      const marker = state.doc.sliceString(from + 1, from + 2);
      decorations.push(Decoration.replace({ widget: new TaskCheckbox(marker, from) }).range(from, to));
    } else if (name === 'QuoteMark') {
      lineStyle(from, 'wb-quote');
      hideQuoteMark(from, to);
    }
    // CodeMirror owns line breaking/scroll mapping. No DOM-only hacks: every replacement maps to its source range.
  } });
  for (const [number, skin] of calloutLines) {
    decorations.push(Decoration.line({ attributes: calloutAttributes(skin) }).range(state.doc.line(number).from));
  }
  return Decoration.set(decorations, true);
}

const previewField = StateField.define<DecorationSet>({
  create: previewDecorations,
  update(value, tr) {
    return tr.docChanged || tr.selection || caretParked(tr.startState) !== caretParked(tr.state)
      || syntaxTree(tr.startState) !== syntaxTree(tr.state) || wikiContextChanged(tr.startState, tr.state)
      || tr.startState.facet(propertyDisplay) !== tr.state.facet(propertyDisplay) || tr.startState.facet(propertyTypes) !== tr.state.facet(propertyTypes)
      || tr.startState.facet(propertyControls) !== tr.state.facet(propertyControls)
      || tr.startState.field(propertyDraft, false) !== tr.state.field(propertyDraft, false)
      || tr.startState.field(embedRevisions, false) !== tr.state.field(embedRevisions, false)
      || tr.startState.field(calloutState, false) !== tr.state.field(calloutState, false)
      || tr.startState.field(codeHover, false) !== tr.state.field(codeHover, false)
      || tr.effects.some(effect => effect.is(foldEffect) || effect.is(unfoldEffect))
      ? previewDecorations(tr.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

export const livePreview: Extension = [frontmatterPreview, codeHover, calloutState, propertyDraft, previewField, codeHoverEvents, inlineCodeBackground];

export function insertAtSelection(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input' });
}

export function selectionAt(state: EditorState, anchor: number, head = anchor) {
  const valid = (pos: number) => Math.min(state.doc.length, Math.max(0, Number.isFinite(pos) ? Math.floor(pos) : 0));
  return EditorSelection.single(valid(anchor), valid(head));
}
