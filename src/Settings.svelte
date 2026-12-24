<script module lang="ts">
  export type SettingsSection = 'general' | 'files' | 'sync' | 'editor' | 'appearance' | 'shortcuts' | 'advanced' | 'ai';
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Cloud, Files, FolderOpen, Keyboard, PencilLine, Settings2, SlidersHorizontal, Sparkles, X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { snippetLimit } from './html-style';
  import { gallerySizes, gallerySizePreset, type GallerySize } from './gallery-size';
  import type { PropertyDisplay } from './property-preview';
  import type { WorkspaceInfo } from './native';
  import type { FileLocation, FileLocations } from './file-locations';

  const sections = [
    { id: 'general', label: 'General', icon: Settings2 },
    { id: 'files', label: 'Files and links', icon: Files },
    { id: 'sync', label: 'Sync', icon: Cloud },
    { id: 'editor', label: 'Editor', icon: PencilLine },
    { id: 'appearance', label: 'Appearance', icon: Sparkles },
    { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
    { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
    { id: 'ai', label: 'AI Completion', icon: Sparkles },
  ] as const satisfies readonly { id: SettingsSection; label: string; icon: typeof Settings2 }[];
  type Props = {
    dialog?: HTMLDialogElement; section: SettingsSection; mod: string; workspace: WorkspaceInfo;
    fileLocations: FileLocations; vaultFolders: string[]; onFileLocationsChange: (locations: FileLocations) => void;
    live: boolean; modal: boolean; lineNumbers: boolean; spellcheck: boolean; propertiesMode: PropertyDisplay;
    editorFontSize: number; defaultFontSize: number; readableWidth: boolean; canResetWidth: boolean; focusMode: boolean;
    imageBackgroundBlending: boolean; onImageBackgroundBlending: () => void;
    gallerySize: GallerySize; onGallerySize: (size: GallerySize) => void;
    snippetDraft: string; snippetMessage: string; canInsertAttachment: boolean;
    onClose: () => void; onLive: (value: boolean) => void; onVim: () => void; onLineNumbers: () => void;
    onSpellcheck: () => void; onPropertiesMode: (value: PropertyDisplay) => void; onFontSize: (value: number) => void;
    onReadableWidth: () => void; onResetWidth: () => void; onFocusMode: () => void;
    onOpenVault: () => void; onOpenPreview: () => void; onPalette: () => void; onTags: () => void;
    onInsertAttachment: () => void; onApplySnippet: () => void; aiPanel: Snippet; syncPanel: Snippet;
  };
  let {
    dialog = $bindable(), section = $bindable(), mod, workspace, fileLocations, vaultFolders, onFileLocationsChange,
    live, modal, lineNumbers, spellcheck, propertiesMode,
    editorFontSize, defaultFontSize, readableWidth, canResetWidth, focusMode, snippetDraft = $bindable(), snippetMessage,
    imageBackgroundBlending, onImageBackgroundBlending,
    gallerySize, onGallerySize, canInsertAttachment, onClose, onLive, onVim, onLineNumbers, onSpellcheck, onPropertiesMode, onFontSize,
    onReadableWidth, onResetWidth, onFocusMode, onOpenVault, onOpenPreview, onPalette, onTags, onInsertAttachment, onApplySnippet, aiPanel, syncPanel,
  }: Props = $props();
  let body: HTMLDivElement;
  const heading = $derived(sections.find(item => item.id === section)?.label ?? 'General');
  const alt = $derived(mod === '⌘' ? '⌥' : 'Alt');
  const shortcuts = $derived([
    ['Settings', `${mod} ,`], ['Keyboard shortcuts', '?'],
    ['Command palette', `${mod} K`, ...(modal ? [': in Vim'] : [])], ['Search all notes', `${mod} Shift F`],
    ['Find in note', `${mod} F`], ['Find next / previous', `${mod} G`, `${mod} Shift G`],
    ['New note', `${mod} N`], ['Rename vault file', 'F2'], ['Insert wikilink', `${mod} Shift K`],
    ['Set heading level', `${mod} 1–6`], ['Remove heading', `${mod} 0`],
    ['Add file property', `${mod} ;`], ['New tab / close tab', `${mod} T`, `${mod} W`],
    ['Next / previous tab', 'Ctrl Tab', 'Ctrl Shift Tab', ...(mod === '⌘' ? ['⌥ Tab', '⌥ Shift Tab'] : [])], ['Quick Open', `${mod} P`], ['Open File', `${mod} O`],
    ['Open Folder as Vault', `${mod} ${alt} O`], ['Focus mode', `${mod} ${alt} F`], ['Toggle sidebar', `${mod} B`],
    ['Focus file tree / return to note', `${mod} Shift E`], ['Navigate file tree', '↑ ↓ ← →', ...(modal ? ['j k h l'] : [])],
    ['Refresh note', `${mod} R`], ['Full screen', mod === '⌘' ? '⌃ ⌘ F' : 'F11'],
    ...(mod === '⌘' ? [['Minimize / hide', '⌘ M', '⌘ H']] : []), ['Quit', `${mod} Q`],
  ]);

  function setLocation(kind: 'notes' | 'attachments', change: Partial<FileLocation>) {
    onFileLocationsChange({ ...fileLocations, [kind]: { ...fileLocations[kind], ...change } });
  }

  function selectSection(next: SettingsSection) {
    if (section !== next) {
      section = next;
      body?.scrollTo(0, 0);
    }
  }

  async function tabKeys(event: KeyboardEvent, index: number) {
    const n = sections.length;
    const next = event.key === 'ArrowDown' ? (index + 1) % n : event.key === 'ArrowUp' ? (index + n - 1) % n
      : event.key === 'Home' ? 0 : event.key === 'End' ? n - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    const id = sections[next].id;
    selectSection(id);
    await tick();
    dialog?.querySelector<HTMLElement>(`#settings-tab-${id}`)?.focus();
  }
</script>

{#snippet toggle(label: string, description: string, value: boolean, change: () => void)}
  <div class="row">
    <div><strong>{label}</strong><small>{description}</small></div>
    <button type="button" class="switch" role="switch" aria-label={label} aria-checked={value} onclick={change}><span></span></button>
  </div>
{/snippet}

{#snippet fileLocation(kind: 'notes' | 'attachments')}
  {@const location = fileLocations[kind]}
  <div class="row destination">
    <div><label for={`settings-location-${kind}`}><strong>Default location for new {kind}</strong></label>
      <small>{kind === 'notes' ? 'Where to create notes when no folder is chosen.' : 'Where to save pasted, dropped, or imported files.'}</small></div>
    <select class="control" id={`settings-location-${kind}`} value={location.mode}
      onchange={event => setLocation(kind, { mode: event.currentTarget.value as FileLocation['mode'] })}>
      <option value="root">Vault folder</option>
      <option value="specified">In the folder specified below</option>
      <option value="current">Same folder as current file</option>
      {#if kind === 'attachments'}<option value="subfolder">In subfolder under current folder</option>{/if}
    </select>
  </div>
  {#if location.mode === 'specified'}
    <div class="row destination">
      <div><label for={`settings-folder-${kind}`}><strong>{kind === 'notes' ? 'Folder to create new notes in' : 'Attachment folder path'}</strong></label>
        <small>Enter a path relative to the vault folder. Leave blank to use the vault folder.</small></div>
      <input class="control" id={`settings-folder-${kind}`} list="settings-vault-folders" type="text" spellcheck="false"
        placeholder={kind === 'notes' ? 'e.g. Inbox' : 'e.g. Assets/Attachments'} value={location.path}
        oninput={event => setLocation(kind, { path: event.currentTarget.value })} />
    </div>
  {:else if location.mode === 'subfolder'}
    <div class="row destination">
      <div><label for="settings-attachment-subfolder"><strong>Subfolder name</strong></label>
        <small>Created inside the current note’s folder when needed. Leave blank to use that folder directly.</small></div>
      <input class="control" id="settings-attachment-subfolder" type="text" spellcheck="false" placeholder="e.g. Attachments"
        value={location.subfolder ?? ''} oninput={event => setLocation(kind, { subfolder: event.currentTarget.value })} />
    </div>
  {/if}
{/snippet}

<dialog class="workspace-settings legible" bind:this={dialog} use:dismissBackdrop={onClose} aria-label="Writeback settings"
  oncancel={(event) => { event.preventDefault(); onClose(); }}>
  <div class="settings-layout">
    <aside>
      <div class="title">Settings</div>
      <div class="tabs" role="tablist" aria-label="Settings sections" aria-orientation="vertical">
        {#each sections as item, index (item.id)}
          <button type="button" role="tab" id={`settings-tab-${item.id}`} aria-controls="settings-panel" aria-selected={section === item.id}
            tabindex={section === item.id ? 0 : -1} title={item.label} onclick={() => selectSection(item.id)} onkeydown={(event) => tabKeys(event, index)}>
            <item.icon size={16} aria-hidden="true" /><span>{item.label}</span>
          </button>
        {/each}
      </div>
    </aside>
    <div class="pane" id="settings-panel" role="tabpanel" aria-labelledby={`settings-tab-${section}`}>
      <header><h2>{heading}</h2><button type="button" class="icon-button" aria-label="Close settings" title="Close (Esc)" onclick={onClose}><X size={16} /></button></header>
      <div class="body" bind:this={body}>
        {#if section === 'general'}
          <div class="workspace-card">
            <FolderOpen size={18} aria-hidden="true" />
            <div><small>Current workspace</small><strong>{workspace.kind === 'folder' ? workspace.name : workspace.kind === 'preview' ? 'Preview Workspace' : 'Local files'}</strong>
              <small class="workspace-path">{workspace.kind === 'folder' ? workspace.root : workspace.kind === 'preview' ? 'A separate workspace with sample notes.' : 'No vault folder selected.'}</small></div>
          </div>
          <div class="row"><div><strong>Vault folder</strong><small>Open a folder of Markdown notes.</small></div><button class="control" onclick={onOpenVault}>Open Folder as Vault…</button></div>
          {#if workspace.kind !== 'preview'}
            <div class="row"><div><strong>Sample notes</strong><small>Try Writeback without changing your vault.</small></div><button class="control" onclick={onOpenPreview}>Use Preview Workspace</button></div>
          {/if}
          <h3>Workspace tools</h3>
          <div class="tools"><button class="control" onclick={onPalette}>Command palette…</button><button class="control" onclick={onTags}>Browse tags</button>
            {#if canInsertAttachment}<button class="control" onclick={onInsertAttachment}>Insert attachment</button>{/if}
          </div>
        {:else if section === 'files'}
          {#if workspace.kind === 'folder'}
            <p>These preferences are saved for this vault. Existing files are not moved.</p>
            {@render fileLocation('notes')}
            {@render fileLocation('attachments')}
            <h3>Trash</h3>
            <div class="row destination">
              <div><label for="settings-trash-destination"><strong>Deleted files</strong></label>
                <small>Choose where to move files and folders when you trash them.</small></div>
              <select class="control" id="settings-trash-destination" value={fileLocations.trash}
                onchange={event => onFileLocationsChange({ ...fileLocations, trash: event.currentTarget.value === 'vault' ? 'vault' : 'system' })}>
                <option value="system">Move to system trash</option>
                <option value="vault">Move to vault trash (.trash folder)</option>
              </select>
            </div>
            <h3>Quick Archive</h3>
            <div class="row destination">
              <div><label for="settings-archive-folder"><strong>Archive folder location</strong></label>
                <small>Enter a vault-relative path. If you archive the file you’re viewing, Writeback opens the next file in its original folder.</small></div>
              <input class="control" id="settings-archive-folder" list="settings-vault-folders" type="text" spellcheck="false"
                placeholder="e.g. Archive/Processed" value={fileLocations.archiveFolder}
                oninput={event => onFileLocationsChange({ ...fileLocations, archiveFolder: event.currentTarget.value })} />
            </div>
            <datalist id="settings-vault-folders">{#each vaultFolders as folder (folder)}<option value={folder}></option>{/each}</datalist>
          {:else}
            <p>Open a folder as a vault to configure where new notes and attachments are saved.</p>
            <button type="button" class="control" onclick={onOpenVault}>Open Folder as Vault…</button>
          {/if}
        {:else if section === 'editor'}
          <p>These preferences are saved for the current workspace.</p>
          {@render toggle('Live Preview', 'Render Markdown in place while you edit.', live, () => onLive(!live))}
          {@render toggle('Vim editing', 'Use Vim modes and keybindings in notes.', modal, onVim)}
          {@render toggle('Line numbers', 'Show line numbers in the editor gutter.', lineNumbers, onLineNumbers)}
          {@render toggle('Spellcheck', 'Underline possible spelling mistakes as you type.', spellcheck, onSpellcheck)}
          <div class="row"><div><label for="settings-properties"><strong>Properties in document</strong></label><small>Choose how note metadata appears in Live Preview.</small></div>
            <select class="control" id="settings-properties" value={propertiesMode} onchange={(event) => onPropertiesMode(event.currentTarget.value as PropertyDisplay)}>
              <option value="visible">Visible</option><option value="hidden">Hidden</option><option value="source">Source</option>
            </select>
          </div>
        {:else if section === 'appearance'}
          <div class="row"><div><label for="settings-font-size"><strong>Editor text size</strong></label><small>Text size for notes in this workspace.</small></div>
            <div class="size-control"><input class="control" type="number" id="settings-font-size" min="10" max="28" step="1" value={editorFontSize}
              onchange={(event) => { const input = event.currentTarget; if (Number.isFinite(input.valueAsNumber)) onFontSize(input.valueAsNumber); void tick().then(() => input.value = String(editorFontSize)); }} /> <span aria-hidden="true">px</span></div>
          </div>
          {@render toggle('Readable line width', 'Limit line length instead of filling the pane.', readableWidth, onReadableWidth)}
          {@render toggle('Image background blending', 'Blend solid image backgrounds that match the current color scheme. Applies to all workspaces.', imageBackgroundBlending, onImageBackgroundBlending)}
          {#if workspace.kind === 'folder'}
            <div class="row"><div><label for="settings-gallery-size"><strong>Gallery card size</strong></label><small>Size of note and folder cards in this vault.</small></div>
              <select class="control" id="settings-gallery-size" value={gallerySize} onchange={(event) => onGallerySize(gallerySizePreset(event.currentTarget.value).id)}>
                {#each gallerySizes as preset (preset.id)}<option value={preset.id}>{preset.label}</option>{/each}
              </select>
            </div>
          {/if}
          {@render toggle('Focus mode', 'Hide the sidebar and the editor’s Source/Live Preview button for this session.', focusMode, onFocusMode)}
          <div class="tools resets"><button class="control" disabled={editorFontSize === defaultFontSize} onclick={() => onFontSize(defaultFontSize)}>Reset text size</button>
            <button class="control" disabled={!canResetWidth} onclick={onResetWidth}>Reset editor width</button></div>
        {:else if section === 'shortcuts'}
          <p>Common Writeback shortcuts on this device.</p>
          <dl>{#each shortcuts as [label, ...keys] (label)}<div><dt>{label}</dt><dd>{#each keys as key (key)}<kbd>{key}</kbd>{/each}</dd></div>{/each}</dl>
        {:else if section === 'sync'}
          {@render syncPanel()}
        {:else if section === 'ai'}
          {@render aiPanel()}
        {:else}
          <label for="html-snippet-css"><strong>HTML CSS snippet</strong></label>
          <p id="settings-css-help">Style HTML classes in notes in this workspace. Writeback applies only supported formatting. To remove an applied snippet, clear the field and apply again.</p>
          <textarea id="html-snippet-css" aria-describedby="settings-css-help" rows="6" maxlength={snippetLimit} bind:value={snippetDraft} spellcheck="false" placeholder={'.example { color: teal; }'}></textarea>
          <div class="tools snippet-actions"><button class="control" onclick={onApplySnippet}>Apply HTML styles</button><span role="status">{snippetMessage}</span></div>
        {/if}
      </div>
      <footer><button type="button" class="control primary" onclick={onClose}>Done</button></footer>
    </div>
  </div>
</dialog>

<style>
  dialog { background-color: color-mix(in srgb, var(--material-tint, var(--raised)) 42%, var(--raised)); color: var(--ink); width: min(720px, calc(100vw - 32px)); height: min(495px, calc(100dvh - 40px)); max-width: none; max-height: none; padding: 0; border-radius: 18px; overflow: hidden; }
  dialog::backdrop { background: rgb(0 0 0 / .38); }
  .settings-layout { height: 100%; display: grid; grid-template-columns: 172px minmax(0, 1fr); }
  aside { min-height: 0; overflow: auto; padding: 18px 10px; background: var(--rail-hover); border-inline-end: 1px solid var(--line); }
  .title { padding: 2px 10px 12px; font-size: 15px; font-weight: 650; }
  .tabs { display: grid; gap: 3px; }
  .tabs button { display: flex; align-items: center; gap: 10px; min-height: 35px; padding: 0 10px; border-radius: 8px; text-align: start; color: var(--muted); }
  .tabs button:hover, .control:hover:not(:disabled) { background: var(--teal-wash); color: var(--ink); }
  .tabs button[aria-selected='true'] { background: var(--rail-selected); color: var(--ink); font-weight: 600; }
  .pane { min-height: 0; display: flex; flex-direction: column; }
  header, footer { flex: none; display: flex; align-items: center; padding: 12px 22px; }
  header { justify-content: space-between; border-bottom: 1px solid var(--line); }
  footer { justify-content: flex-end; border-top: 1px solid var(--line); }
  h2 { margin: 0; font-size: 16px; font-weight: 650; }
  h3 { margin: 16px 0 8px; font-size: 12px; }
  .body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 14px 22px; }
  .row { display: flex; align-items: center; justify-content: space-between; gap: 8px 18px; padding: 11px 0; border-bottom: 1px solid var(--line); }
  strong { font-weight: 620; }
  p, small { color: var(--muted); font-size: 12px; }
  p { margin: 0 0 8px; }
  small { display: block; margin-top: 3px; }
  .workspace-card { display: flex; align-items: center; gap: 12px; padding: 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--rail-hover); }
  .workspace-card strong { display: block; margin-top: 2px; }
  .workspace-card small:first-child { margin: 0; }
  .workspace-path { overflow-wrap: anywhere; }
  .switch { flex: none; position: relative; width: 38px; height: 22px; border-radius: 999px; background: var(--rail-control); border: 1px solid var(--legible-rim); }
  .switch[aria-checked='true'] { background: var(--teal); border-color: transparent; }
  .switch span { position: absolute; inset: 2px auto 2px 2px; width: 16px; border-radius: 50%; background: var(--muted); }
  .switch[aria-checked='true'] span { transform: translateX(16px); background: var(--paper); }
  .control { flex: none; min-height: 30px; border-radius: 8px; border: 1px solid var(--line); padding: 4px 10px; background: var(--rail-control); color: var(--ink); font: inherit; }
  .destination { flex-wrap: wrap; }
  .destination > .control { width: min(100%, 235px); }
  .destination > div { flex: 1 1 170px; }
  .control:focus-visible { outline: 2px solid var(--ring); outline-offset: 1px; }
  .control.primary { min-width: 64px; background: var(--accent); color: var(--accent-ink); font-weight: 650; }
  .control.primary:hover { background: var(--accent); color: var(--accent-ink); filter: brightness(1.09); }
  .size-control { flex: none; color: var(--muted); }
  .size-control input { width: 4.1em; font-variant-numeric: tabular-nums; }
  .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .resets, .snippet-actions { margin-top: 12px; }
  .snippet-actions span { color: var(--muted); font-size: 12px; }
  dl { margin: 0; }
  dl div { display: flex; justify-content: space-between; align-items: baseline; gap: 3px 12px; flex-wrap: wrap; padding: 7px 0; border-bottom: 1px solid var(--line); }
  dd { margin: 0; display: flex; flex-wrap: wrap; gap: 4px; }
  kbd { padding: 3px 5px; border-radius: 5px; background: var(--rail-control); color: var(--ink); }
  textarea { display: block; width: 100%; margin-top: 10px; padding: 8px; resize: vertical; border: 1px solid var(--legible-rim); border-radius: 8px; background: var(--paper); font: 12px/1.5 var(--mono); }
  @media (max-width: 570px) {
    .settings-layout { grid-template-columns: 49px minmax(0, 1fr); }
    aside { padding: 12px 6px; }
    .title { display: none; }
    .tabs button { justify-content: center; padding: 0; }
    .tabs span { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
    header, footer, .body { padding-inline: 12px; }
    .row:has(> .control) { flex-wrap: wrap; }
  }
</style>
