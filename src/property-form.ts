import { defaultPropertyType, propertyTypes } from './properties';
import type { Property, PropertyInput, PropertyType, PropertyTypes, PropertyValue } from './properties';
import { isTagName } from './markdown-extras';

export const propertyLabels: Record<PropertyType, string> = {
  text: 'Text', list: 'List', number: 'Number', checkbox: 'Checkbox', date: 'Date', datetime: 'Date & time', tags: 'Tags',
};
const literalNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function editorValue(value: PropertyValue | undefined): string {
  if (!Array.isArray(value)) return value == null ? '' : String(value);
  return value.map(item => typeof item === 'string' && (literalNumber.test(item) || item !== item.trim() || item.startsWith('"') || !item) ? JSON.stringify(item) : String(item)).join('\n');
}

function inputValue(type: PropertyType, raw: string): PropertyValue | { error: string } {
  if (type === 'number') {
    if (!raw.trim()) return null;
    return literalNumber.test(raw.trim()) ? Number(raw) : { error: 'Enter a number, not an expression.' };
  }
  if (type === 'checkbox') return raw === 'true' ? true : raw === 'false' ? false : null;
  if (type !== 'list' && type !== 'tags') return raw || null;
  const values: (string | number)[] = [];
  for (const line of raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    if (type === 'tags') {
      const tag = line.replace(/^#/, '');
      if (!isTagName(tag)) return { error: `Invalid tag: ${line}` };
      values.push(tag);
    } else if (line.startsWith('"') && line.endsWith('"')) {
      try { values.push(JSON.parse(line) as string); } catch { values.push(line); }
    } else values.push(literalNumber.test(line) ? Number(line) : line);
  }
  return values;
}

export function propertyForm(doc: Document, {
  initial, schema, alias, save, cancel,
}: {
  initial?: Property;
  schema: PropertyTypes;
  alias: boolean;
  save: (next?: PropertyInput) => string | undefined;
  cancel: () => void;
}) {
  const form = doc.createElement('form');
  form.className = 'wb-property-form';
  form.setAttribute('aria-label', alias ? 'Add alias' : initial ? `Edit property ${initial.name}` : 'Add property');
  const name = doc.createElement('input');
  name.value = initial?.name ?? '';
  name.placeholder = 'Property name';
  name.setAttribute('aria-label', 'Property name');
  name.maxLength = 128;
  name.required = !alias;
  name.spellcheck = false;
  const type = doc.createElement('select');
  type.setAttribute('aria-label', 'Property type');
  const fields = doc.createElement('div');
  fields.className = 'wb-property-fields';
  const controls = doc.createElement('div');
  controls.className = 'wb-property-form-actions';
  const alert = doc.createElement('p');
  alert.className = 'wb-property-error';
  alert.setAttribute('role', 'alert');
  const action = (label: string, handler?: () => void) => {
    const control = doc.createElement('button');
    control.type = handler ? 'button' : 'submit';
    control.textContent = label;
    if (handler) control.onclick = handler;
    controls.append(control);
    return control;
  };
  if (initial && !alias) action('Remove property', () => { alert.textContent = save() ?? ''; }).className = 'wb-property-remove';
  action('Cancel', cancel);
  const submit = action(alias ? 'Add alias' : initial ? 'Save property' : 'Add property');
  submit.className = 'wb-property-submit';
  form.append(...(alias ? [] : [name]), fields, controls, alert);

  let choice: PropertyType | undefined;
  let value: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const selectedType = () => {
    const key = name.value.trim().toLowerCase();
    const assigned = Object.hasOwn(schema, key) ? schema[key] : undefined;
    const inferred = assigned ?? initial?.type ?? 'text';
    return defaultPropertyType(key) ?? choice ?? (inferred === 'tags' ? 'list' : inferred);
  };
  const renderValue = (raw: string) => {
    const current = selectedType();
    if (!alias) {
      const builtin = defaultPropertyType(name.value.trim());
      type.replaceChildren();
      for (const option of propertyTypes) {
        if (option === 'tags' && builtin !== 'tags') continue;
        const el = type.appendChild(doc.createElement('option'));
        el.value = option;
        el.textContent = propertyLabels[option];
      }
      type.value = current;
      type.disabled = !!builtin;
    }
    if (!alias && (current === 'tags' || current === 'list')) {
      const textarea = doc.createElement('textarea');
      textarea.rows = Math.max(2, Math.min(5, raw.split('\n').length));
      textarea.maxLength = 12000;
      textarea.placeholder = current === 'tags' ? 'One tag per line' : 'One value per line';
      value = textarea;
    } else if (!alias && current === 'checkbox') {
      const select = doc.createElement('select');
      for (const [key, label] of [['', 'Not set'], ['true', 'Checked'], ['false', 'Unchecked']]) {
        const el = select.appendChild(doc.createElement('option'));
        el.value = key;
        el.textContent = label;
      }
      value = select;
    } else {
      const input = doc.createElement('input');
      input.maxLength = 2048;
      input.placeholder = alias ? 'New alias' : 'Property value';
      if (!alias && current === 'number') input.inputMode = 'decimal';
      if (!alias && current === 'date') input.type = 'date';
      if (!alias && current === 'datetime') { input.type = 'datetime-local'; input.step = '1'; }
      // A type assigned in the vault can disagree with an existing YAML value.
      // Leave those values visible rather than letting native date fields erase them.
      if (raw && input.type !== 'text') {
        input.value = raw;
        if (!input.value) input.type = 'text';
      }
      value = input;
    }
    value.value = raw;
    value.setAttribute('aria-label', alias ? 'Alias' : 'Property value');
    fields.replaceChildren(...(alias ? [value] : [value, type]));
  };
  name.oninput = () => {
    const before = type.value;
    const locked = type.disabled;
    choice = undefined;
    if (selectedType() !== before || locked !== !!defaultPropertyType(name.value.trim())) renderValue(value.value);
  };
  type.onchange = () => { choice = type.value as PropertyType; renderValue(value.value); type.focus(); };
  form.oninput = () => { alert.textContent = ''; };
  form.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); cancel(); }
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) { event.preventDefault(); form.requestSubmit(); }
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (alias) {
      const entry = value.value.trim();
      const existing = Array.isArray(initial?.value) ? initial.value : [];
      if (!entry || Array.from(entry).length > 160 || /[\[\]|\p{Cc}]/u.test(entry)) alert.textContent = 'Enter an alias up to 160 characters without brackets or pipes.';
      else if (existing.length >= 48) alert.textContent = 'This note already has 48 aliases.';
      else if (existing.some(item => String(item).trim().toLowerCase() === entry.toLowerCase())) alert.textContent = 'This alias already exists.';
      else alert.textContent = save({ name: initial?.name ?? 'aliases', type: 'list', value: [...existing, entry] }) ?? '';
      return;
    }
    const current = selectedType();
    const parsed = inputValue(current, value.value);
    alert.textContent = parsed && typeof parsed === 'object' && 'error' in parsed
      ? parsed.error : save({ name: name.value, type: current, value: parsed }) ?? '';
  };
  renderValue(alias ? '' : editorValue(initial?.value));
  return { form, focus: () => (alias || initial ? value : name).focus() };
}
