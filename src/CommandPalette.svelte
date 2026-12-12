<script lang="ts">
  import { onMount } from 'svelte';
  import { Search, X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import type { AppCommand } from './vim-prompt';

  let { commands, choose, dismiss }: {
    commands: AppCommand[]; choose: (command: AppCommand) => void; dismiss: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let input: HTMLInputElement;
  let query = $state('');
  let index = $state(0);
  const matches = $derived.by(() => {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return commands.filter(({ id, label }) => words.every(word => `${id} ${label}`.toLowerCase().includes(word)));
  });

  onMount(() => { dialog.showModal(); input.focus(); });

  function keys(event: KeyboardEvent) {
    if (event.isComposing || !matches.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      index = (index + (event.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      dialog.querySelector(`#command-choice-${index}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && matches[index]) {
      event.preventDefault();
      choose(matches[index]);
    }
  }
</script>

<dialog class="picker legible command-palette" aria-label="Command palette" bind:this={dialog} use:dismissBackdrop={dismiss}
  oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <div class="picker-input"><Search size={18} />
    <input bind:this={input} value={query} oninput={(event) => { query = event.currentTarget.value; index = 0; }} onkeydown={keys}
      aria-label="Find a command" role="combobox" aria-autocomplete="list" aria-controls="command-choices"
      aria-expanded={matches.length > 0} aria-activedescendant={matches[index] ? `command-choice-${index}` : undefined} placeholder="Find a command…" />
    <button class="icon-button" aria-label="Close command palette" onclick={dismiss}><X size={15} /></button>
  </div>
  <div class="picker-items" id="command-choices" role="listbox" aria-label="Commands">
    {#each matches as command, i (command.id)}
      <button id={`command-choice-${i}`} role="option" tabindex="-1" class:current={index === i} aria-selected={index === i} onclick={() => choose(command)}>{command.label}</button>
    {/each}
  </div>
  {#if !matches.length}<p class="note-search-status" role="status">No matching commands.</p>{/if}
</dialog>
