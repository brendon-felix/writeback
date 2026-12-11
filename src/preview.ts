import { foldable, foldEffect, syntaxTree, unfoldEffect } from '@codemirror/language';
import { decorateList, foldToggle } from './lists';
import { TaskCheckbox } from './tasks';
import { codeHover, codeHoverEvents, decorateCode } from './code-preview';
import { frontmatterPreview, frontmatterReplacement, hiddenFrontmatter } from './frontmatter';
import type { Extension } from '@codemirror/state';
import { EditorSelection, EditorState, StateField } from '@codemirror/state';
import type { Range } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { MarkdownConfig } from '@lezer/markdown';

export const wikiMarkdown: MarkdownConfig = {
  defineNodes: ['WikiLink'],
  parseInline: [{
    name: 'WikiLink', before: 'Link',
    parse(cx, next, from) {
      if (next !== 91 || cx.char(from + 1) !== 91 || cx.char(from - 1) === 33) return -1;
      for (let pos = from + 2; pos < cx.end; pos++) {
        const char = cx.char(pos);
        if (char === 10 || char === 13 || char === 91) return -1;
        if (char === 93) {
          return cx.char(pos + 1) === 93 && pos > from + 2
            ? cx.addElement(cx.elt('WikiLink', from, pos + 2)) : -1;
        }
      }
      return -1;
    },
  }],
};

export function wikiParts(state: EditorState, from: number, to: number) {
  const inner = state.doc.sliceString(from + 2, to - 2);
  const pipe = inner.indexOf('|');
  const rawTarget = (pipe === -1 ? inner : inner.slice(0, pipe)).replace(/\\$/, '').trim();
  const [id, ...heading] = rawTarget.split('#');
  return { id, heading: heading.join('#') || undefined, labelFrom: from + 2 + (pipe < 0 ? 0 : pipe + 1), labelTo: to - 2 };
}

export function wikiAt(state: EditorState, position: number) {
  let match: ReturnType<typeof wikiParts> | undefined;
  syntaxTree(state).iterate({ from: position, to: position, enter(node) {
    if (node.name === 'WikiLink' && position >= node.from && position <= node.to) match = wikiParts(state, node.from, node.to);
  } });
  return match;
}

const inline: Record<string, { className: string; marker: string }> = {
  StrongEmphasis: { className: 'wb-strong', marker: 'EmphasisMark' },
  Emphasis: { className: 'wb-emphasis', marker: 'EmphasisMark' },
  InlineCode: { className: 'wb-inline-code', marker: 'CodeMark' },
  Strikethrough: { className: 'wb-strike', marker: 'StrikethroughMark' },
};

export function previewDecorations(state: EditorState): DecorationSet {
  const decorations: Range<Decoration>[] = [];
  const propertiesEnd = state.facet(hiddenFrontmatter);
  if (propertiesEnd) decorations.push(frontmatterReplacement.range(0, propertiesEnd));
  const touched = (from: number, to: number) => state.selection.ranges.some((range) => range.from <= to && range.to >= from);
  const hide = (from: number, to: number) => { if (to > from) decorations.push(Decoration.replace({}).range(from, to)); };
  const mark = (from: number, to: number, cls: string, attributes?: Record<string, string>) => {
    if (to > from) decorations.push(Decoration.mark({ class: cls, attributes }).range(from, to));
  };
  const lineStyle = (at: number, cls: string) => decorations.push(Decoration.line({ class: cls }).range(state.doc.lineAt(at).from));

  syntaxTree(state).iterate({ enter(node) {
    const { from, to, name } = node;
    if (name !== 'Document' && from < propertiesEnd) return false;
    if (name === 'ListItem') decorateList(state, node.node, decorations);
    if (/^(?:ATX|Setext)Heading[1-6]$/.test(name)) {
      const section = foldable(state, state.doc.lineAt(from).from, state.doc.lineAt(to).to);
      if (section) decorations.push(foldToggle(state, section, from, 'heading'));
    }
    if (name === 'FencedCode') {
      decorateCode(state, node.node, decorations);
      return false;
    }
    if (name === 'WikiLink') {
      if (!touched(from, to)) {
        const { id, heading, labelFrom, labelTo } = wikiParts(state, from, to);
        hide(from, labelFrom);
        hide(labelTo, to);
        mark(labelFrom, labelTo, 'wb-wiki', { role: 'link', 'data-note': id, 'data-heading': heading ?? '', title: 'Open linked note' });
      } else mark(from, to, 'wb-wiki-source');
      return false;
    }
    if (/^ATXHeading[1-6]$/.test(name)) {
      lineStyle(from, `wb-heading wb-h${name.at(-1)}`);
      if (!touched(from, to)) {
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
      if (!touched(from, state.doc.lineAt(from).to)) hide(from, to);
    }
    // CodeMirror owns line breaking/scroll mapping. No DOM-only hacks: every replacement maps to its source range.
  } });
  return Decoration.set(decorations, true);
}

const previewField = StateField.define<DecorationSet>({
  create: previewDecorations,
  update(value, tr) {
    return tr.docChanged || tr.selection || syntaxTree(tr.startState) !== syntaxTree(tr.state)
      || tr.startState.field(codeHover, false) !== tr.state.field(codeHover, false)
      || tr.effects.some(effect => effect.is(foldEffect) || effect.is(unfoldEffect))
      ? previewDecorations(tr.state) : value;
  },
  provide: field => EditorView.decorations.from(field),
});

export const livePreview: Extension = [frontmatterPreview, codeHover, previewField, codeHoverEvents];

export function insertAtSelection(view: EditorView, text: string) {
  view.dispatch(view.state.replaceSelection(text), { userEvent: 'input' });
}

export function selectionAt(state: EditorState, anchor: number, head = anchor) {
  const valid = (pos: number) => Math.min(state.doc.length, Math.max(0, Number.isFinite(pos) ? Math.floor(pos) : 0));
  return EditorSelection.single(valid(anchor), valid(head));
}
