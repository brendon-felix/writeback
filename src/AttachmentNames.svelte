<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { Paperclip, X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { attachmentNameParts, namedAttachment } from './attachment-names';

  let { names, onsubmit, onclose }: { names: readonly string[]; onsubmit: (names: string[]) => void; onclose: () => void } = $props();
  const parts = untrack(() => names.map(attachmentNameParts));
  let input = $state(parts.map(({ stem }) => stem.replace(/[/\\:<>"|?*\p{Cc}]/gu, '-').replace(/^\.+|\.+$/g, '').trim() || 'Attachment'));
  let problem = $state('');
  let dialog: HTMLDialogElement;
  let first = $state<HTMLInputElement>();
  onMount(() => { dialog.showModal(); first?.select(); });

  function submit(event: SubmitEvent) {
    event.preventDefault();
    const result = [];
    for (const [at, text] of input.entries()) {
      const checked = namedAttachment(text, names[at]);
      if ('error' in checked) {
        problem = `${input.length > 1 ? `File ${at + 1}: ` : ''}${checked.error}`;
        dialog.querySelectorAll('input')[at]?.focus();
        return;
      }
      result.push(checked.name);
    }
    onsubmit(result);
  }
</script>

<dialog class="picker glass vault-dialog attachment-names" aria-labelledby="attachment-name-title" bind:this={dialog} use:dismissBackdrop={onclose}
  oncancel={(event) => { event.preventDefault(); onclose(); }}>
  <form onsubmit={submit}>
    <header><Paperclip size={17} aria-hidden="true" /><h2 id="attachment-name-title">{names.length === 1 ? 'Name attachment' : 'Name attachments'}</h2><button type="button" class="icon-button" aria-label="Cancel attachment import" onclick={onclose}><X size={15} /></button></header>
    <p>Choose the {names.length === 1 ? 'filename' : 'filenames'} to use in this vault. File extensions are kept automatically.</p>
    <div class="name-fields">
      {#each parts as { suffix }, at}
        <label>
          <span>{names.length === 1 ? 'Filename' : names[at]}</span>
          <span class="name-field">
            {#if at === 0}<input bind:this={first} bind:value={input[at]} required spellcheck="false" oninput={() => { problem = ''; }} />
            {:else}<input bind:value={input[at]} required spellcheck="false" oninput={() => { problem = ''; }} />{/if}
            {#if suffix}<span class="extension" aria-hidden="true">{suffix}</span>{/if}
          </span>
        </label>
      {/each}
    </div>
    {#if problem}<p class="vault-problem" role="alert">{problem}</p>{/if}
    <div class="vault-dialog-buttons"><button type="button" onclick={onclose}>Cancel</button><button type="submit">Insert {names.length === 1 ? 'attachment' : 'attachments'}</button></div>
  </form>
</dialog>

<style>
  header { display: flex; align-items: center; gap: 8px; }
  header h2 { flex: 1; }
  .name-fields { display: grid; gap: 10px; max-height: 48vh; overflow-y: auto; padding: 2px; }
  .name-field { display: flex; align-items: center; border: 1px solid var(--line); border-radius: 7px; }
  .name-field:focus-within { outline: 2px solid var(--ring); }
  .name-field input { outline: none; border: 0; min-width: 0; }
  .extension { color: var(--muted); padding-inline: 8px; }
</style>
