<script lang="ts">
  import { ChevronDown, Clock3, FileText, FolderOpen, Search, SquarePen } from 'lucide-svelte';
  import type { NoteSummary } from './native';

  let { notes, mod, needsVault, onOpenVault, onSync, onPreview, onOpenNote, onQuickOpen, onOpenFile, onSearch, onNewNote }: {
    notes: NoteSummary[]; mod: string; needsVault: boolean;
    onOpenVault: () => void; onSync?: () => void; onPreview: () => void; onOpenNote: (id: string) => void;
    onQuickOpen: () => void; onOpenFile: () => void; onSearch: () => void; onNewNote: () => void;
  } = $props();
  const actions = $derived([
    { label: 'New note', description: 'Start a blank note', shortcut: 'N', icon: SquarePen, run: onNewNote },
    { label: 'Quick open', description: 'Find a note by name', shortcut: 'P', icon: FileText, run: onQuickOpen },
    { label: 'Open file', description: 'Browse for a file', shortcut: 'O', icon: FolderOpen, run: onOpenFile },
    { label: 'Search all notes', description: 'Find text across your notes', shortcut: 'Shift F', icon: Search, run: onSearch },
  ]);
</script>

<section class="new-tab" data-main-scroll aria-label="New tab">
  <div class="launcher" class:onboarding={needsVault}>
    {#if needsVault}
      <h1>Open a vault</h1>
      <p>Choose an existing folder for your notes. Writeback opens its Markdown files in place and saves new notes there.</p>
      <button class="open-vault" onclick={onOpenVault}><FolderOpen size={17} /> Open Folder as Vault…</button>
      <div class="secondary" role="group" aria-label="Other ways to open notes">
        {#if onSync}<button onclick={onSync}>Set up Writeback Sync…</button>{/if}
        <button onclick={onOpenFile}>Open a single file…</button>
        <button onclick={onPreview}>Use Preview Workspace</button>
      </div>
    {:else}
      <h1>New tab</h1>
      <div class="actions" role="group" aria-label="Create or open a note">
        {#each actions as action (action.label)}
          <button type="button" aria-label={action.label} onclick={action.run}>
            <span class="action-icon"><action.icon size={17} aria-hidden="true" /></span>
            <span class="action-copy"><strong>{action.label}</strong><small>{action.description}</small></span>
            <kbd>{mod} {action.shortcut}</kbd>
          </button>
        {/each}
      </div>
    {/if}
    {#if notes.length}
      <details class="recent">
        <summary><Clock3 size={15} aria-hidden="true" /><span>Recent notes</span><ChevronDown size={15} class="disclosure" aria-hidden="true" /></summary>
        <ul>
          {#each notes as note (note.id)}
            <li><button type="button" onclick={() => onOpenNote(note.id)} title={note.title}><FileText size={14} aria-hidden="true" /><span>{note.title}</span><small>{note.group}</small></button></li>
          {/each}
        </ul>
      </details>
    {/if}
  </div>
</section>

<style>
  .new-tab { flex: 1; min-inline-size: 0; min-height: 0; overflow: auto; display: flex; padding: clamp(72px, 16vh, 132px) 22px 42px; }
  .launcher { width: min(100%, 360px); margin-inline: auto; }
  .onboarding { width: min(100%, 400px); margin-block: auto; }
  h1 { margin: 0 0 20px; font-size: 28px; font-weight: 650; letter-spacing: -.035em; }
  p { color: var(--muted); margin: -7px 0 17px; }
  .open-vault { width: fit-content; min-height: 42px; background: var(--teal-wash); border: 1px solid var(--ring); color: var(--teal); }
  .open-vault:hover { background: color-mix(in srgb, var(--teal) 20%, var(--inset)); }
  :global(.mac) .open-vault { min-height: 36px; border-color: transparent; background: var(--accent); color: var(--accent-ink); font-weight: 600; }
  :global(.mac) .open-vault:hover { background: color-mix(in srgb, var(--accent) 90%, var(--accent-ink)); }
  .secondary { display: flex; flex-wrap: wrap; gap: 2px 6px; margin: 9px -8px 0; }
  .secondary button { width: auto; color: var(--muted); }
  .actions { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
  button { display: flex; align-items: center; gap: 10px; width: 100%; padding: 8px 10px; text-align: start; border-radius: 8px; }
  button:hover { background: var(--teal-wash); color: var(--teal); }
  .actions button { min-height: 56px; padding: 9px 12px; border: 1px solid var(--line); border-radius: 12px; background: var(--raised); }
  .actions button:hover { background: var(--teal-wash); border-color: var(--teal); }
  .action-icon { flex: none; display: grid; place-items: center; width: 32px; height: 32px; border-radius: 8px; background: var(--inset); color: var(--teal); }
  .action-copy { flex: 1; min-width: 0; display: grid; gap: 2px; }
  .action-copy strong { font-size: 13px; font-weight: 650; }
  .action-copy small { color: var(--muted); }
  kbd { padding: 3px 5px; border: 1px solid var(--line); border-radius: 5px; background: var(--paper); }
  .recent { margin-block-start: 18px; border: 1px solid var(--line); border-radius: 12px; }
  summary { display: flex; align-items: center; gap: 9px; padding: 10px 12px; border-radius: 11px; color: var(--muted); font-size: 12px; font-weight: 600; cursor: pointer; list-style: none; }
  summary::-webkit-details-marker { display: none; }
  summary span { flex: 1; }
  summary:hover, details[open] summary { color: var(--ink); background: var(--inset); }
  summary:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  details[open] summary { border-end-start-radius: 0; border-end-end-radius: 0; }
  details[open] summary :global(.disclosure) { transform: rotate(180deg); }
  details:not([open]) > ul { display: none; }
  ul { list-style: none; margin: 0; padding: 3px 6px; border-top: 1px solid var(--line); }
  li + li { border-top: 1px solid var(--line); }
  li button { color: var(--muted); }
  li button span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  small { font-size: 11px; color: var(--faint); }
</style>
