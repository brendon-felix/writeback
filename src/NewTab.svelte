<script lang="ts">
  import { Clock3, FileText, FolderOpen, Search, SquarePen } from 'lucide-svelte';
  import type { NoteSummary } from './native';

  let { notes, mod, needsVault, onOpenVault, onPreview, onOpenNote, onQuickOpen, onOpenFile, onSearch, onNewNote }: {
    notes: NoteSummary[]; mod: string; needsVault: boolean;
    onOpenVault: () => void; onPreview: () => void; onOpenNote: (id: string) => void;
    onQuickOpen: () => void; onOpenFile: () => void; onSearch: () => void; onNewNote: () => void;
  } = $props();
  const actions = $derived([
    { label: 'New note', shortcut: 'N', icon: SquarePen, run: onNewNote },
    { label: 'Quick open', shortcut: 'P', icon: FileText, run: onQuickOpen },
    { label: 'Open file', shortcut: 'O', icon: FolderOpen, run: onOpenFile },
    { label: 'Search all notes', shortcut: 'Shift F', icon: Search, run: onSearch },
  ]);
</script>

<section class="new-tab" data-main-scroll aria-label="New tab">
  <div class="launcher">
    {#if needsVault}
      <h1>Open a vault</h1>
      <p>Choose an existing folder for your notes. Writeback opens its Markdown files in place and saves new notes there.</p>
      <button class="open-vault" onclick={onOpenVault}><FolderOpen size={17} /> Open Folder as Vault…</button>
      <div class="secondary" role="group" aria-label="Other ways to open notes">
        <button onclick={onOpenFile}>Open a single file…</button>
        <button onclick={onPreview}>Use Preview Workspace</button>
      </div>
    {:else}
      <h1>New tab</h1>
      <div class="actions" role="group" aria-label="Create or open a note">
        {#each actions as action (action.label)}
          <button onclick={action.run}><action.icon size={16} /><span>{action.label}</span><kbd>{mod} {action.shortcut}</kbd></button>
        {/each}
      </div>
    {/if}
    {#if notes.length}
      <h2><Clock3 size={13} /> Recent notes</h2>
      <ul>
        {#each notes as note (note.id)}
          <li><button onclick={() => onOpenNote(note.id)} title={note.title}><FileText size={14} /><span>{note.title}</span><small>{note.group}</small></button></li>
        {/each}
      </ul>
    {/if}
  </div>
</section>

<style>
  .new-tab { flex: 1; min-height: 0; overflow: auto; display: flex; padding: 82px 22px 42px; }
  .launcher { width: min(100%, 400px); margin: auto; }
  h1 { margin: 0 0 18px; font-size: 24px; font-weight: 650; letter-spacing: -.03em; }
  p { color: var(--muted); margin: -7px 0 17px; }
  .open-vault { width: fit-content; min-height: 42px; background: var(--teal-wash); border: 1px solid var(--ring); color: var(--teal); }
  .open-vault:hover { background: color-mix(in srgb, var(--teal) 20%, var(--inset)); }
  .secondary { display: flex; flex-wrap: wrap; gap: 2px 6px; margin: 9px -8px 0; }
  .secondary button { width: auto; color: var(--muted); }
  .actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 170px), 1fr)); gap: 7px; }
  button { display: flex; align-items: center; gap: 9px; width: 100%; padding: 8px 10px; text-align: left; border-radius: 8px; }
  button:hover { background: var(--teal-wash); color: var(--teal); }
  button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .actions button { min-height: 42px; border: 1px solid var(--line); background: var(--inset); }
  .actions button:hover { background: var(--teal-wash); border-color: var(--teal); }
  h2 { display: flex; align-items: center; gap: 7px; margin: 23px 0 7px; color: var(--muted); font-size: 12px; font-weight: 600; }
  ul { list-style: none; margin: 0; padding: 0; }
  li + li { border-top: 1px solid var(--line); }
  li button { color: var(--muted); }
  small { font-size: 11px; color: var(--faint); }
</style>
