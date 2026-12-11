import { Compartment, Facet, Transaction } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { changeProperty, readProperties } from './properties';
import type { Property, PropertyInput, PropertyTypes } from './properties';
import { webLink } from './html-preview';
import { isTagName } from './markdown-extras';

export type PropertyDisplay = 'visible' | 'hidden' | 'source';
export const propertyEdit = Transaction.userEvent.of('input.property');
export type PropertyControls = {
  edit: (view: EditorView, property?: Property) => void;
  source: () => void;
  follow: (view: EditorView, target: string, heading?: string, inNewTab?: boolean) => void;
  openWeb: (url: string) => void;
  searchTag: (name: string) => void;
};
export const propertyControls = Facet.define<PropertyControls, PropertyControls | undefined>({ combine: values => values[0] });
export const propertyDisplay = Facet.define<PropertyDisplay, PropertyDisplay>({ combine: values => values[0] ?? 'hidden' });
const noTypes: PropertyTypes = Object.freeze({});
export const propertyTypes = Facet.define<PropertyTypes, PropertyTypes>({ combine: values => values[0] ?? noTypes });
export const propertyView = new Compartment();
const noteClass = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/;

export const notePropertyClasses = EditorView.editorAttributes.compute(['doc', propertyControls], state => {
  if (!state.facet(propertyControls)) return {} as { class?: string };
  const row = readProperties(state.doc.sliceString(0, 64_000)).rows.find(row => row.name.toLowerCase() === 'cssclasses');
  const classes = Array.isArray(row?.value) ? row.value.filter((name): name is string => typeof name === 'string' && noteClass.test(name)) : [];
  return { class: classes.slice(0, 12).map(name => `wb-note-property-${name}`).join(' ') };
});

export function updateProperty(view: EditorView, previous: string | undefined, next: PropertyInput | undefined) {
  if (view.state.readOnly) return 'This note is read-only.';
  // CodeMirror positions use normalized LF; the transaction preserves the
  // editor state's configured line separator when handing text to the saver.
  const result = changeProperty(view.state.doc.sliceString(0, 64_001), previous, next);
  if ('error' in result) return result.error;
  view.dispatch({ changes: result.change, annotations: [propertyEdit, isolateHistory.of('full')] });
}

export class PropertiesWidget extends WidgetType {
  constructor(readonly source: string, readonly schema: PropertyTypes, readonly actions: PropertyControls) { super(); }
  eq(other: PropertiesWidget) { return this.source === other.source && this.schema === other.schema && this.actions === other.actions; }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const section = doc.createElement('section');
    section.className = 'wb-properties';
    section.setAttribute('aria-label', 'Note properties');
    const button = (text: string, label: string, action: (event: MouseEvent) => void) => {
      const element = doc.createElement('button');
      element.type = 'button';
      element.textContent = text;
      element.setAttribute('aria-label', label);
      element.onclick = action;
      return element;
    };
    const header = section.appendChild(doc.createElement('header'));
    header.append('Properties', button('＋', 'Add property', () => this.actions.edit(view)), button('YAML', 'Edit properties in Source', this.actions.source));
    const { rows, error } = readProperties(this.source, this.schema);
    if (error) section.appendChild(doc.createElement('p')).textContent = error;
    const values = section.appendChild(doc.createElement('dl'));
    for (const row of rows) {
      const name = values.appendChild(doc.createElement('dt'));
      name.textContent = row.name;
      name.title = `${row.name} · ${row.type}`;
      const value = values.appendChild(doc.createElement('dd'));
      if (!row.editable) value.append('Edit in Source');
      else if (row.type === 'checkbox' && (row.value === null || typeof row.value === 'boolean')) {
        const check = value.appendChild(doc.createElement('input'));
        check.type = 'checkbox';
        check.checked = row.value === true;
        check.indeterminate = row.value === null;
        check.setAttribute('aria-label', row.name);
        check.onchange = () => updateProperty(view, row.name, { ...row, value: check.checked });
      } else {
        const items = Array.isArray(row.value) ? row.value : row.value === null ? [] : [row.value];
        if (!items.length) value.append('—');
        items.forEach((item, index) => {
          if (index) value.append(' · ');
          const text = String(item);
          const link = /^\[\[([^\[\]|#]*)(?:#([^\[\]|]+))?(?:\|([^\[\]]+))?\]\]$/.exec(text);
          const url = webLink(text);
          const tag = row.type === 'tags' ? text.trim().replace(/^#/, '') : '';
          if (isTagName(tag)) {
            const control = button(`#${tag}`, `Find notes tagged #${tag}`, () => this.actions.searchTag(tag));
            control.className = 'wb-tag';
            control.setAttribute('role', 'link');
            value.append(control);
          } else if (link && (link[1] || link[2])) value.append(button(link[3] ?? (link[1] || link[2]), `Open ${text}`, event => this.actions.follow(view, link[1], link[2], event.metaKey || event.ctrlKey)));
          else if (url) value.append(button(text, `Open ${text} in browser`, () => this.actions.openWeb(url)));
          else value.append(text);
        });
      }
      if (row.editable) {
        const edit = button('Edit', `Edit property ${row.name}`, () => this.actions.edit(view, row));
        edit.className = 'wb-property-edit';
        value.append(edit);
      }
    }
    section.addEventListener('keydown', event => {
      if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); view.focus(); return; }
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const controls = Array.from(values.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input'));
      const current = controls.indexOf(event.target as HTMLButtonElement);
      const target = controls[current + (event.key === 'ArrowUp' ? -1 : 1)];
      if (current >= 0 && target) { event.preventDefault(); target.focus(); }
    });
    return section;
  }
}