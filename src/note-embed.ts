import { Facet, StateEffect, StateField } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import type { WikiContext } from './wiki-links';

export type EmbedSpec = { id?: string; caption: string; heading?: string; from: number; context?: WikiContext; sameNoteDoc?: object; revision?: number };
export type EmbedRenderer = (parent: EditorView, content: HTMLElement, spec: EmbedSpec, signal: AbortSignal) => Promise<void>;
export const renderNoteEmbed = Facet.define<EmbedRenderer, EmbedRenderer | undefined>({ combine: values => values[0] });

export const refreshEmbeddedNote = StateEffect.define<string>();
export const embedRevisions = StateField.define<ReadonlyMap<string, number>>({
  create: () => new Map(),
  update(revisions, tr) {
    const changes = tr.effects.filter(effect => effect.is(refreshEmbeddedNote));
    if (!changes.length) return revisions;
    const next = new Map(revisions);
    for (const { value } of changes) {
      const revision = (next.get(value) ?? 0) + 1;
      next.delete(value);
      next.set(value, revision);
      if (next.size > 512) next.delete(next.keys().next().value!);
    }
    return next;
  },
});

const lifetimes = new WeakMap<HTMLElement, AbortController>();

export class NoteEmbedWidget extends WidgetType {
  constructor(readonly spec: EmbedSpec) { super(); }

  eq(other: NoteEmbedWidget) {
    const a = this.spec, b = other.spec;
    return a.id === b.id && a.caption === b.caption && a.heading === b.heading && a.from === b.from
      && a.context === b.context && a.sameNoteDoc === b.sameNoteDoc && a.revision === b.revision;
  }

  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const card = doc.createElement('section');
    card.className = 'wb-note-embed';
    card.setAttribute('aria-label', `Embedded note: ${this.spec.caption}`);
    const content = doc.createElement('div');
    content.className = 'wb-note-embed-body';
    card.append(content);
    const lifetime = new AbortController();
    lifetimes.set(card, lifetime);
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => view.requestMeasure());
      observer.observe(card);
      lifetime.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
    }
    if (!this.spec.id) {
      content.textContent = 'No unique note found.';
      content.classList.add('wb-note-embed-unavailable');
    } else {
      content.textContent = 'Loading note…';
      content.setAttribute('aria-busy', 'true');
      void view.state.facet(renderNoteEmbed)?.(view, content, this.spec, lifetime.signal).then(() => {
        content.removeAttribute('aria-busy');
        if (!lifetime.signal.aborted) view.requestMeasure();
      }).catch(error => {
        if (lifetime.signal.aborted) return;
        content.removeAttribute('aria-busy');
        content.textContent = String(error instanceof Error ? error.message : error);
        content.classList.add('wb-note-embed-unavailable');
        view.requestMeasure();
      });
    }
    return card;
  }

  destroy(dom: HTMLElement) {
    lifetimes.get(dom)?.abort();
  }
}
