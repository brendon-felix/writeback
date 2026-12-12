<script lang="ts">
  import { onMount } from 'svelte';
  import { X } from 'lucide-svelte';
  import { defaultPropertyType, propertyTypes } from './properties';
  import type { Property, PropertyInput, PropertyType, PropertyValue, PropertyTypes } from './properties';
  import { dismissBackdrop } from './dismiss-backdrop';

  let { initial, schema, onsave, onclose, aliases = false }: {
    initial?: Property; aliases?: boolean;
    schema: PropertyTypes;
    onsave: (next?: PropertyInput) => string | undefined;
    onclose: () => void;
  } = $props();
  function display(value: PropertyValue | undefined) {
    if (!Array.isArray(value)) return value == null ? '' : String(value);
    return value.map(item => typeof item === 'string' && (/^[+-]?(?:\d|\.\d)/.test(item) || item !== item.trim() || item.startsWith('"') || !item) ? JSON.stringify(item) : String(item)).join('\n');
  }
  let dialog: HTMLDialogElement;
  let nameInput = $state<HTMLInputElement>();
  let name = $state('');
  let choice = $state<PropertyType | ''>('');
  let raw = $state('');
  let error = $state('');
  let previousType = $state<PropertyType>();
  const canonical = $derived(name.trim().toLowerCase());
  const builtin = $derived(defaultPropertyType(name.trim()));
  const known = $derived(Object.hasOwn(schema, canonical) ? schema[canonical] : undefined);
  const type = $derived(builtin ?? (choice || known || previousType || 'text'));
  const labels: Record<PropertyType, string> = { text: 'Text', list: 'List', number: 'Number', checkbox: 'Checkbox', date: 'Date', datetime: 'Date & time', tags: 'Tags' };
  const literalNumber = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

  onMount(() => {
    const row = initial;
    name = row?.name ?? (aliases ? 'aliases' : '');
    previousType = row?.type;
    raw = aliases ? '' : display(row?.value);
    dialog.showModal();
    nameInput?.focus();
  });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    if (aliases) {
      const alias = raw.trim();
      const existing = Array.isArray(initial?.value) ? initial.value : [];
      if (!alias || Array.from(alias).length > 160 || /[\[\]|\p{Cc}]/u.test(alias)) { error = 'Enter an alias up to 160 characters without brackets or pipes.'; return; }
      if (existing.length >= 48) { error = 'This note already has 48 aliases.'; return; }
      if (existing.some(value => String(value).trim().toLowerCase() === alias.toLowerCase())) { error = 'This alias already exists.'; return; }
      const problem = onsave({ name, type: 'list', value: [...existing, alias] });
      if (problem) error = problem;
      else onclose();
      return;
    }
    let value: PropertyValue = raw || null;
    if (type === 'number' && raw.trim()) {
      if (!literalNumber.test(raw.trim())) { error = 'Enter a number, not an expression.'; return; }
      value = Number(raw);
    }
    if (type === 'checkbox') value = raw === 'true' ? true : raw === 'false' ? false : null;
    if (type === 'list' || type === 'tags') {
      value = [];
      for (const line of raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
        if (type === 'tags') {
          const tag = line.replace(/^#/, '');
          if (!/^[\p{L}\p{M}\p{N}\p{S}_/\u200d-]+$/u.test(tag) || !/[\p{L}\p{S}_-]/u.test(tag) || tag.startsWith('/') || tag.endsWith('/') || tag.includes('//')) {
            error = `Invalid tag: ${line}`;
            return;
          }
          value.push(tag);
        } else if (line.startsWith('"') && line.endsWith('"')) {
          try { value.push(JSON.parse(line) as string); } catch { value.push(line); }
        } else value.push(literalNumber.test(line) ? Number(line) : line);
      }
    }
    const problem = onsave({ name, type, value });
    if (problem) error = problem;
    else onclose();
  }
  function remove() {
    const problem = onsave();
    if (problem) error = problem;
    else onclose();
  }
</script>

<dialog class="picker property-dialog glass" aria-label={aliases ? 'Add alias' : initial ? 'Edit property' : 'Add property'} bind:this={dialog} use:dismissBackdrop={onclose}
  oncancel={(event) => { event.preventDefault(); onclose(); }}>
  <form onsubmit={submit}>
    <header><h2>{aliases ? 'Add alias' : initial ? 'Edit property' : 'Add property'}</h2><button type="button" class="icon-button" aria-label="Close properties" onclick={onclose}><X size={15} /></button></header>
    {#if aliases}
      <label>Alias <input required maxlength="2048" bind:this={nameInput} bind:value={raw} oninput={() => { error = ''; }} /></label>
    {:else}
      <label>Name <input required maxlength="128" bind:this={nameInput} bind:value={name} oninput={() => { choice = ''; error = ''; }} /></label>
      <label>Type <select value={type} disabled={!!builtin} onchange={(event) => { choice = event.currentTarget.value as PropertyType; error = ''; }}>
        {#each propertyTypes as option}{#if option !== 'tags' || builtin === 'tags'}<option value={option}>{labels[option]}</option>{/if}{/each}
      </select></label>
      {#if type === 'list' || type === 'tags'}
        <label>{type === 'tags' ? 'Tags (one per line)' : 'Values (one per line)'} <textarea rows="4" maxlength="12000" bind:value={raw}></textarea></label>
      {:else if type === 'checkbox'}
        <label>Value <select value={raw} onchange={(event) => { raw = event.currentTarget.value; }}><option value="">Unset</option><option value="true">Checked</option><option value="false">Unchecked</option></select></label>
      {:else}
        <label>Value <input type={type === 'date' ? 'date' : type === 'datetime' ? 'datetime-local' : 'text'} step={type === 'datetime' ? 1 : undefined} inputmode={type === 'number' ? 'decimal' : undefined} maxlength="2048" value={raw} oninput={(event) => { raw = event.currentTarget.value; }} /></label>
      {/if}
    {/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <footer>
      {#if initial && !aliases}<button type="button" class="settings-reset" onclick={remove}>Remove</button>{/if}
      <button type="submit" class="settings-reset">{aliases ? 'Add alias' : 'Save property'}</button>
    </footer>
  </form>
</dialog>

<style>
  form { padding: 14px; display: grid; gap: 10px; }
  header, footer { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  footer { justify-content: end; }
  h2 { font-size: 15px; margin: 0; }
  label { display: grid; gap: 4px; font-size: 12px; }
  input, select, textarea { box-sizing: border-box; width: 100%; padding: 6px; border: 1px solid var(--line); border-radius: 6px; background: var(--paper); color: inherit; font: inherit; }
  p { color: var(--danger); font-size: 12px; margin: 0; }
</style>