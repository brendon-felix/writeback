<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { LayoutTemplate, X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { attachmentNameParts, namedAttachment } from './attachment-names';

  let { name, folder, selection, onsave, onclose }: { name: string; folder: string; /** How many items are being saved, if not the whole board. */ selection?: number;
    /** Returns what went wrong, if anything. */ onsave: (name: string) => Promise<string | undefined>; onclose: () => void } = $props();
  let input = $state(untrack(() => attachmentNameParts(name).stem));
  let problem = $state('');
  let saving = $state(false);
  let dialog: HTMLDialogElement;
  let field: HTMLInputElement;
  onMount(() => { dialog.showModal(); field.select(); });

  const close = () => { if (!saving) onclose(); };

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (saving) return;
    const checked = namedAttachment(input, name);
    if ('error' in checked) problem = checked.error;
    else {
      saving = true;
      problem = await onsave(checked.name) ?? '';
      saving = false;
    }
    if (problem) field?.focus();
  }
</script>

<dialog class="picker legible vault-dialog" aria-labelledby="template-name-title" bind:this={dialog} use:dismissBackdrop={close}
  oncancel={(event) => { event.preventDefault(); close(); }}>
  <form onsubmit={submit}>
    <header><LayoutTemplate size={17} aria-hidden="true" /><h2 id="template-name-title">Save as template</h2><button type="button" class="icon-button" aria-label="Cancel saving template" onclick={close}><X size={15} /></button></header>
    <p>Saves a copy of {selection ? `${selection} selected ${selection === 1 ? 'item' : 'items'}` : 'this whiteboard'} in {folder}.</p>
    <label>Name <input type="text" bind:this={field} bind:value={input} required spellcheck="false" oninput={() => { problem = ''; }} /></label>
    {#if problem}<p class="vault-problem" role="alert">{problem}</p>{/if}
    <div class="vault-dialog-buttons"><button type="button" onclick={close} disabled={saving}>Cancel</button><button type="submit" disabled={saving}>{saving ? 'Saving…' : 'Save template'}</button></div>
  </form>
</dialog>

<style>
  header { display: flex; align-items: center; gap: 8px; }
  header h2 { flex: 1; }
</style>
