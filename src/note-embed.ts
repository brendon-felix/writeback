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
type OpenNote = (id: string, heading?: string, inNewTab?: boolean) => void;

export class NoteEmbedWidget extends WidgetType {
  constructor(readonly spec: EmbedSpec, readonly open: OpenNote) { super(); }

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
    const bar = doc.createElement('div');
    bar.className = 'wb-note-embed-bar';
    const title = doc.createElement(this.spec.id ? 'button' : 'span');
    title.className = this.spec.id ? 'wb-wiki' : 'wb-wiki-source wb-wiki-unresolved';
    title.textContent = this.spec.caption;
    if (title instanceof HTMLButtonElement) {
      title.type = 'button';
      title.title = 'Open embedded note';
      title.onclick = (event) => this.open(this.spec.id!, this.spec.heading, event.metaKey || event.ctrlKey);
    }
    const edit = doc.createElement('button');
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', 'Edit embed source');
    edit.onclick = () => {
      view.dispatch({ selection: { anchor: this.spec.from } });
      view.focus();
    };
    bar.append(title, edit);
    const content = doc.createElement('div');
    content.className = 'wb-note-embed-body';
    card.append(bar, content);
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
      void view.state.facet(renderNoteEmbed)?.(view, content, this.spec, lifetime.signal).then(() => {
        if (!lifetime.signal.aborted) view.requestMeasure();
      }).catch(error => {
        if (lifetime.signal.aborted) return;
        title.classList.add('wb-wiki-unresolved');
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

export const openNoteEmbed = Facet.define<OpenNote, OpenNote | undefined>({ combine: values => values[0] });
