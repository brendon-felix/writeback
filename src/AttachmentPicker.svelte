<script lang="ts">
  import { onMount } from 'svelte';
  import { Paperclip, X } from 'lucide-svelte';
  import { desktop } from './native';
  import { dismissBackdrop } from './dismiss-backdrop';

  let { root, choose, importFiles, dismiss }: { root: string; choose: (path: string) => void; importFiles: (files: File[]) => void; dismiss: () => void } = $props();
  let input: HTMLInputElement;
  let dialog: HTMLDialogElement;
  let paths = $state.raw<string[]>([]);
  let filter = $state('');
  let status = $state('Looking for attachments…');
  const matches = $derived(paths.filter(path => path.toLowerCase().includes(filter.trim().toLowerCase())).slice(0, 100));

  onMount(() => {
    let mounted = true;
    dialog.showModal();
    void desktop.attachments(root).then(result => { if (mounted) { paths = result; status = ''; } })
      .catch(error => { if (mounted) status = String(error); });
    return () => { mounted = false; };
  });
</script>

<dialog class="picker legible attachment-picker" aria-label="Insert attachment from vault" bind:this={dialog} use:dismissBackdrop={dismiss} oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <div class="picker-input"><Paperclip size={18}/><input aria-label="Find an attachment" placeholder="Find an attachment in this vault…" bind:value={filter} onkeydown={event => { if (event.key === 'Enter' && matches.length && !event.isComposing) { event.preventDefault(); choose(matches[0]); } }} />
    <button class="icon-button" aria-label="Close attachments" onclick={dismiss}><X size={15}/></button>
  </div>
  <div class="note-search-hits">
    {#each matches as path (path)}
      <button aria-label={`Embed ${path}`} onclick={() => choose(path)}><Paperclip size={14}/><span><strong>{path.split('/').at(-1)}</strong><small>{path}</small></span></button>
    {/each}
  </div>
  <div class="attachment-picker-actions">
    <button class="open-file-action" onclick={() => input.click()}><Paperclip size={14}/> Import files…</button>
    <input type="file" multiple hidden bind:this={input} accept=".avif,.bmp,.gif,.jpg,.jpeg,.png,.svg,.webp,.3gp,.flac,.m4a,.mp3,.ogg,.wav,.mkv,.mov,.mp4,.ogv,.webm,.pdf,.canvas" onchange={event => { const files = Array.from(event.currentTarget.files ?? []); if (files.length) importFiles(files); }} />
  </div>
  <p class="note-search-status" role="status">{status || (matches.length ? 'Select an attachment to embed it in the note.' : paths.length ? 'No matching attachments.' : 'Save a file to this vault, or paste or drop a file into the note.')}</p>
</dialog>

<style>
  .attachment-picker-actions { display: flex; padding: 5px 9px; }
</style>
