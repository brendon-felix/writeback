<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { Command, Search, Terminal } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { paletteResults, type AppCommand, type VimPalettePrompt } from './command-palette';

  let { commands, context, vim, choose, dismiss }: {
    commands: AppCommand[]; context: string; vim?: VimPalettePrompt;
    choose: (command: AppCommand) => void; dismiss: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let results: HTMLDivElement;
  let query = $state('');
  let index = $state(0);
  const matches = $derived(paletteResults(commands, query, vim));
  const selected = $derived(Math.min(index, Math.max(0, matches.length - 1)));

  onMount(() => {
    const panel = dialog;
    query = vim?.initial ?? '';
    panel.showModal();
    input.focus();
    input.setSelectionRange(query.length, query.length);
    return () => { if (panel.open) panel.close(); };
  });

  async function keys(event: KeyboardEvent) {
    if (event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!matches.length) return;
      index = (selected + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      await tick();
      results.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
    } else if (event.key === 'Enter') {
      event.preventDefault();
      if (matches[selected]) choose(matches[selected]);
    }
  }
</script>

<dialog class="picker legible command-palette" aria-label="Command palette" bind:this={dialog} use:dismissBackdrop={dismiss}
  oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <div class="heading"><strong>Actions</strong><span>{context}</span><button class="keycap" aria-label="Close command palette" onclick={dismiss}>Esc</button></div>
  <div class="search">
    {#if vim}<span aria-hidden="true" class="colon">:</span>{:else}<Search size={18} />{/if}
    <input bind:this={input} value={query} oninput={(event) => { query = event.currentTarget.value; index = 0; results.scrollTop = 0; }} onkeydown={keys}
      aria-label={vim ? 'Search commands or enter a Vim Ex command' : 'Search commands'} role="combobox" aria-autocomplete="list" aria-controls="command-choices"
      aria-expanded="true" aria-activedescendant={matches[selected] ? `command-choice-${selected}` : undefined}
      placeholder={vim ? 'Search actions or enter an Ex command…' : 'Try “quick open” or “insert wikilink”…'} />
  </div>
  <div bind:this={results} class="results" id="command-choices" role="listbox" aria-label="Commands">
    {#each matches as command, i (command.id)}
      {@const Icon = command.icon ?? (command.id.startsWith('vim:') ? Terminal : Command)}
      <button id={`command-choice-${i}`} role="option" tabindex="-1" aria-selected={selected === i}
        onpointermove={() => { index = i; }} onclick={() => choose(command)}>
        <span class="icon"><Icon size={16} /></span>
        <span class="label"><strong>{command.label}</strong>{#if command.detail}<small>{command.detail}</small>{/if}</span>
        {#if command.shortcut}<kbd>{command.shortcut}</kbd>{/if}
      </button>
    {/each}
  </div>
  {#if !matches.length}<p role="status">No matching commands.</p>{/if}
  <footer><span><kbd>↑</kbd> <kbd>↓</kbd> Navigate</span><span><kbd>↵</kbd> Run command</span></footer>
</dialog>

<style>
  .command-palette { inset: min(13vh, 105px) 0 auto; width: min(520px, calc(100vw - 32px)); max-height: 84vh; border-radius: 17px; }
  .command-palette[open] { display: flex; flex-direction: column; }
  .heading, .search, footer { display: flex; align-items: center; gap: 10px; }
  .heading { padding: 11px 14px 0; color: var(--muted); font-size: 12px; }
  .heading strong { color: var(--ink); }
  .keycap { margin-left: auto; }
  .search { padding: 12px 14px; color: var(--teal); }
  .colon { width: 18px; text-align: center; font: bold 18px monospace; }
  input { flex: 1; min-width: 0; background: transparent; border: 0; outline: 0; color: var(--ink); font: inherit; }
  .keycap, kbd { border: 1px solid var(--line); border-radius: 5px; background: var(--teal-wash); padding: 2px 6px; color: var(--muted); font: inherit; font-size: 11px; line-height: 1.35; white-space: nowrap; }
  .results { overflow-y: auto; overscroll-behavior: contain; max-height: min(53vh, 370px); padding: 5px; border-block: 1px solid var(--line); }
  .results:empty { padding: 0; border: 0; }
  .results button { display: grid; grid-template-columns: 19px minmax(0, 1fr) auto; align-items: center; gap: 10px; width: 100%; text-align: left; padding: 8px 10px; min-height: 36px; border-radius: 8px; }
  .results button[aria-selected='true'] { background: var(--teal-wash); color: var(--teal); }
  .icon { color: var(--muted); display: grid; place-items: center; }
  .label strong { font-weight: 550; overflow-wrap: anywhere; }
  small { display: block; margin-top: 2px; color: var(--muted); }
  p { color: var(--muted); padding: 18px 14px; margin: 0; border-block: 1px solid var(--line); }
  footer { padding: 8px 14px; color: var(--muted); font-size: 11px; gap: 14px; }
</style>
