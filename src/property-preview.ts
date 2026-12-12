import { Compartment, Facet, StateEffect, StateField, Transaction } from '@codemirror/state';
import { EditorView, WidgetType } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { changeProperty, readProperties } from './properties';
import type { Property, PropertyInput, PropertyTypes } from './properties';
import { webLink } from './html-preview';
import { isTagName } from './markdown-extras';
import { propertyForm, propertyLabels } from './property-form';

export type PropertyDisplay = 'visible' | 'hidden' | 'source';
export const propertyEdit = Transaction.userEvent.of('input.property');
export type PropertyControls = {
  save: (view: EditorView, previous: string | undefined, next?: PropertyInput) => string | undefined;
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
type PropertyDraft = 'property' | 'alias' | null;
const setPropertyDraft = StateEffect.define<PropertyDraft>();
export const propertyDraft = StateField.define<PropertyDraft>({
  create: () => null,
  update(current, tr) {
    for (const effect of tr.effects) if (effect.is(setPropertyDraft)) return effect.value;
    return tr.docChanged ? null : current;
  },
});

export function startPropertyDraft(view: EditorView, draft: NonNullable<PropertyDraft> = 'property') {
  if (view.state.readOnly) return;
  view.dispatch({ effects: [setPropertyDraft.of(draft), ...(view.viewport.from > 0 ? [EditorView.scrollIntoView(0, { y: 'start' })] : [])] });
  const focus = () => {
    const field = view.dom.querySelector<HTMLElement>('.wb-property-add-row input, .wb-property-add-row .wb-property-dismiss');
    if (!field) return false;
    field.focus();
    return true;
  };
  if (!focus()) view.requestMeasure({ read: () => null, write: () => {
    if (view.dom.isConnected && view.state.field(propertyDraft, false) === draft) focus();
  } });
}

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

const typeGlyph: Record<Property['type'], string> = {
  text: 'Aa', list: '≡', number: '#', checkbox: '✓', date: '▦', datetime: '◷', tags: '#',
};
const dateFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeZone: 'UTC' });
const dateTimeFormatter = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
const dateTimeWithSeconds = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });

function displayValue(text: string, type: Property['type']) {
  if (type !== 'date' && type !== 'datetime') return text;
  const timestamp = Date.parse(type === 'date' ? `${text}T00:00:00Z` : `${text}Z`);
  const formatter = type === 'date' ? dateFormatter : text.length === 19 && !text.endsWith(':00') ? dateTimeWithSeconds : dateTimeFormatter;
  return Number.isFinite(timestamp) ? formatter.format(timestamp) : text;
}

export class PropertiesWidget extends WidgetType {
  constructor(readonly source: string, readonly schema: PropertyTypes, readonly actions: PropertyControls, readonly draft: PropertyDraft, readonly showRows: boolean) { super(); }
  eq(other: PropertiesWidget) {
    return this.source === other.source && this.schema === other.schema && this.actions === other.actions && this.draft === other.draft && this.showRows === other.showRows;
  }
  toDOM(view: EditorView) {
    const doc = view.dom.ownerDocument;
    const section = doc.createElement('section');
    section.className = 'wb-properties';
    section.setAttribute('aria-label', 'Note properties');
    const button = (text: string, label: string, action: (event: MouseEvent) => void, className = '') => {
      const element = doc.createElement('button');
      element.type = 'button';
      element.textContent = text;
      element.setAttribute('aria-label', label);
      element.className = className;
      element.onclick = action;
      return element;
    };
    const focusProperty = (name?: string, checkbox = false) => {
      const row = [...view.dom.querySelectorAll<HTMLElement>('.wb-property-row')].find(row => row.dataset.property === name);
      const target = (row ?? view.dom).querySelector<HTMLElement>(row ? (checkbox ? 'input' : '.wb-property-focus') : '.wb-property-add');
      if (target) target.focus({ preventScroll: true });
      else view.focus();
    };
    const header = section.appendChild(doc.createElement('header'));
    const heading = doc.createElement('span');
    heading.textContent = 'Properties';
    const source = button('Source', 'Edit properties in Source', this.actions.source, 'wb-property-source');
    header.append(heading, source);
    const { rows, error } = readProperties(this.source, this.schema);
    const notice = section.appendChild(doc.createElement('p'));
    notice.className = 'wb-property-error';
    notice.setAttribute('role', 'alert');
    notice.textContent = error ?? '';
    const values = section.appendChild(doc.createElement('dl'));
    const footer = section.appendChild(doc.createElement('div'));
    footer.className = 'wb-property-add-row';
    const add = button('+ Add property', 'Add property', () => startPropertyDraft(view), 'wb-property-add');
    add.hidden = !!this.draft || !!error;
    footer.append(add);

    let closeRow: (() => void) | undefined;
    for (const row of this.showRows ? rows : []) {
      const group = values.appendChild(doc.createElement('div'));
      group.className = 'wb-property-row';
      group.dataset.property = row.name;
      const name = group.appendChild(doc.createElement('dt'));
      name.title = `${row.name} · ${row.type}`;
      const icon = doc.createElement('span');
      icon.className = 'wb-property-kind';
      icon.textContent = typeGlyph[row.type];
      icon.setAttribute('aria-hidden', 'true');
      const key = doc.createElement('span');
      key.textContent = row.name;
      name.append(icon, key);
      const cell = group.appendChild(doc.createElement('dd'));
      const contents = cell.appendChild(doc.createElement('div'));
      contents.className = 'wb-property-values';
      const begin = (event: MouseEvent) => {
        closeRow?.();
        const trigger = event.currentTarget as HTMLElement;
        const cancel = (focus = true) => {
          form.parentElement?.remove();
          name.hidden = false;
          cell.hidden = false;
          group.classList.remove('wb-property-editing');
          closeRow = undefined;
          if (focus) trigger.focus({ preventScroll: true });
          view.requestMeasure();
        };
        const { form, focus } = propertyForm(doc, { initial: row, schema: this.schema, alias: false, cancel, save: next => {
          const problem = this.actions.save(view, row.name, next);
          if (!problem) {
            if (group.isConnected) cancel(false);
            focusProperty(next?.name.trim());
          }
          return problem;
        } });
        closeRow = () => cancel(false);
        group.classList.add('wb-property-editing');
        name.hidden = true;
        cell.hidden = true;
        group.appendChild(doc.createElement('dd')).append(form);
        focus();
        view.requestMeasure();
      };
      const editLabel = `Edit property ${row.name}`;
      const checkbox = row.type === 'checkbox' && (row.value === null || typeof row.value === 'boolean');
      let inlineValue = false;
      if (!row.editable) {
        contents.append(button('Edit in Source', `Edit ${row.name} in Source`, this.actions.source, 'wb-property-empty'));
      } else if (checkbox) {
        const label = contents.appendChild(doc.createElement('label'));
        label.className = 'wb-property-boolean';
        const check = label.appendChild(doc.createElement('input'));
        check.type = 'checkbox';
        check.checked = row.value === true;
        check.indeterminate = row.value === null;
        check.setAttribute('aria-label', row.name);
        label.append(row.value === null ? 'Not set' : row.value ? 'Checked' : 'Unchecked');
        check.onchange = () => {
          const problem = this.actions.save(view, row.name, { ...row, value: check.checked });
          if (problem) {
            check.checked = row.value === true;
            check.indeterminate = row.value === null;
            notice.textContent = problem;
            view.requestMeasure();
          } else focusProperty(row.name, true);
        };
      } else {
        const list = Array.isArray(row.value);
        const items = Array.isArray(row.value) ? row.value : row.value === null ? [] : [row.value];
        if (!items.length || row.value === '') {
          contents.append(button('Not set', editLabel, begin, 'wb-property-value wb-property-empty wb-property-focus'));
          inlineValue = true;
        } else for (const item of items) {
          const text = String(item);
          const link = /^\[\[([^\[\]|#]*)(?:#([^\[\]|]+))?(?:\|([^\[\]]+))?\]\]$/.exec(text);
          const url = webLink(text);
          const tag = row.type === 'tags' ? text.trim().replace(/^#/, '') : '';
          const chip = list ? ' wb-property-chip' : '';
          let control: HTMLElement;
          if (isTagName(tag)) {
            control = button(`#${tag}`, `Find notes tagged #${tag}`, () => this.actions.searchTag(tag), `wb-property-link${chip}`);
            control.setAttribute('role', 'link');
          } else if (link && (link[1] || link[2])) {
            control = button(link[3] ?? (link[1] || `#${link[2]}`), `Open ${text}`, event => this.actions.follow(view, link[1], link[2], event.metaKey || event.ctrlKey), `wb-property-link${chip}`);
            control.setAttribute('role', 'link');
          } else if (url) {
            control = button(text, `Open ${text} in browser`, () => this.actions.openWeb(url), `wb-property-link${chip}`);
            control.setAttribute('role', 'link');
          } else {
            control = button(displayValue(text, row.type) || 'Empty item', editLabel, begin, `${chip ? 'wb-property-chip' : 'wb-property-value'}${inlineValue ? '' : ' wb-property-focus'}`);
            if (row.type === 'date' || row.type === 'datetime') control.title = text;
            inlineValue = true;
          }
          contents.append(control);
        }
      }
      if (row.editable && !inlineValue) {
        const edit = button('Edit', editLabel, begin, 'wb-property-edit wb-property-focus');
        edit.title = `${editLabel} · ${propertyLabels[row.type]}`;
        cell.append(edit);
      }
    }
    if (this.draft && !error) {
      const alias = this.draft === 'alias';
      const initial = alias ? rows.find(row => row.name.toLowerCase() === 'aliases') : undefined;
      const cancel = () => {
        view.dispatch({ effects: setPropertyDraft.of(null) });
        focusProperty();
      };
      const { form } = propertyForm(doc, { initial, schema: this.schema, alias, cancel, save: next => {
        const problem = this.actions.save(view, initial?.name, next);
        if (!problem) focusProperty(next?.name.trim());
        return problem;
      } });
      footer.append(form);
    } else if (this.draft) {
      footer.append(button('Cancel', 'Cancel', () => { view.dispatch({ effects: setPropertyDraft.of(null) }); view.focus(); }, 'wb-property-dismiss'));
    }
    section.addEventListener('keydown', event => {
      if (event.altKey && event.key === 'ArrowDown') { event.preventDefault(); view.focus(); }
    });
    return section;
  }
}