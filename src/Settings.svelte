<script module lang="ts">
  export type SettingsSection = 'general' | 'files' | 'sync' | 'editor' | 'appearance' | 'shortcuts' | 'advanced' | 'ai';
</script>

<script lang="ts">
  import { tick, type Snippet } from 'svelte';
  import { Cloud, Files, Keyboard, Palette, PencilLine, Settings2, SlidersHorizontal, Sparkles, X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { snippetLimit } from './html-style';
  import { gallerySizes, gallerySizePreset, type GallerySize } from './gallery-size';
  import { themePreference, type ThemePreference } from './theme.svelte';
  import type { PropertyDisplay } from './property-preview';
  import type { WorkspaceInfo } from './native';
  import { defaultTemplateFolder, type FileLocation, type FileLocations } from './file-locations';

  const sections = [
    { id: 'general', label: 'General', icon: Settings2 },
    { id: 'files', label: 'Files and links', icon: Files },
    { id: 'editor', label: 'Editor', icon: PencilLine },
    { id: 'appearance', label: 'Appearance', icon: Palette },
    { id: 'ai', label: 'AI completion', icon: Sparkles },
    { id: 'sync', label: 'Sync', icon: Cloud },
    { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard },
    { id: 'advanced', label: 'Advanced', icon: SlidersHorizontal },
  ] as const satisfies readonly { id: SettingsSection; label: string; icon: typeof Settings2 }[];
  type Props = {
    dialog?: HTMLDialogElement; section: SettingsSection; mod: string; workspace: WorkspaceInfo;
    fileLocations: FileLocations; vaultFolders: string[]; onFileLocationsChange: (locations: FileLocations) => void;
    live: boolean; modal: boolean; lineNumbers: boolean; spellcheck: boolean; propertiesMode: PropertyDisplay;
    editorFontSize: number; defaultFontSize: number; readableWidth: boolean; canResetWidth: boolean; focusMode: boolean;
    theme: ThemePreference; onTheme: (value: ThemePreference) => void;
    imageBackgroundBlending: boolean; onImageBackgroundBlending: () => void;
    gallerySize: GallerySize; onGallerySize: (size: GallerySize) => void;
    snippetDraft: string; snippetMessage: string; vaults: readonly { root: string; label: string }[];
    onClose: () => void; onLive: (value: boolean) => void; onVim: () => void; onLineNumbers: () => void;
    onSpellcheck: () => void; onPropertiesMode: (value: PropertyDisplay) => void; onFontSize: (value: number) => void;
    onReadableWidth: () => void; onResetWidth: () => void; onFocusMode: () => void;
    onOpenVault: () => void; onOpenPreview: () => void; onSwitchVault: (root: string) => void;
    onApplySnippet: () => void; aiPanel: Snippet; syncPanel: Snippet;
  };
  let {
    dialog = $bindable(), section = $bindable(), mod, workspace, fileLocations, vaultFolders, onFileLocationsChange,
    live, modal, lineNumbers, spellcheck, propertiesMode,
    editorFontSize, defaultFontSize, readableWidth, canResetWidth, focusMode, snippetDraft = $bindable(), snippetMessage,
    theme, onTheme, imageBackgroundBlending, onImageBackgroundBlending,
    gallerySize, onGallerySize, vaults, onClose, onLive, onVim, onLineNumbers, onSpellcheck, onPropertiesMode, onFontSize,
    onReadableWidth, onResetWidth, onFocusMode, onOpenVault, onOpenPreview, onSwitchVault, onApplySnippet, aiPanel, syncPanel,
  }: Props = $props();
  let body: HTMLDivElement;
  const heading = $derived(sections.find(item => item.id === section)?.label ?? 'General');
  const otherVaults = $derived(vaults.filter(vault => workspace.kind !== 'folder' || vault.root !== workspace.root));
  const alt = $derived(mod === '⌘' ? '⌥' : 'Alt');
  const shortcuts = $derived([
    ['Settings', `${mod} ,`], ['Keyboard shortcuts', '?'],
    ['Command palette', `${mod} K`, ...(modal ? [': in Vim'] : [])], ['Search all notes', `${mod} Shift F`],
    ['Find in note', `${mod} F`], ['Find next / previous', `${mod} G`, `${mod} Shift G`],
    ['New note', `${mod} N`], ['Rename vault file', 'F2'], ['Insert wikilink', `${mod} Shift K`],
    ['Request AI completion', `${mod} Shift Enter`], ['Accept / dismiss AI completion', 'Tab', 'Esc'],
    ['Set heading level', `${mod} 1–6`], ['Remove heading', `${mod} 0`],
    ['Add file property', `${mod} ;`], ['New tab / close tab', `${mod} T`, `${mod} W`],
    ['Next / previous tab', 'Ctrl Tab', 'Ctrl Shift Tab', ...(mod === '⌘' ? ['⌥ Tab', '⌥ Shift Tab'] : [])], ['Quick Open', `${mod} P`], ['Open File', `${mod} O`],
    ['Open Folder as Vault', `${mod} ${alt} O`], ['Focus mode', `${mod} ${alt} F`], ['Toggle sidebar', `${mod} B`],
    ['Focus file tree / return to note', `${mod} Shift E`], ['Navigate file tree', '↑ ↓ ← →', ...(modal ? ['j k h l'] : [])],
    ['Refresh note', `${mod} R`], ['Full screen', mod === '⌘' ? '⌃ ⌘ F' : 'F11'],
    ['Whiteboard: select / text', 'V', 'T'], ['Whiteboard: pen / erase', 'P', 'E'], ['Whiteboard: line / arrow', 'L', 'A'],
    ['Whiteboard: shape / rectangle / ellipse', 'S', 'R', 'O'], ['Whiteboard: colour', '1–6'],
    ['Whiteboard: thinner / thicker', '[', ']'], ['Whiteboard: grid / snapping', `${mod} '`, `${mod} Shift '`],
    ['Whiteboard: cut / copy / paste', `${mod} X`, `${mod} C`, `${mod} V`], ['Whiteboard: duplicate', `${mod} D`],
    ['Whiteboard: insert / save template', `${alt} T`, `${alt} Shift T`],
    ['Whiteboard: zoom to fit / actual size', 'Shift 1', `${mod} 0`],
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

  // Reset buttons disappear once used, so hand focus to the setting they changed.
  function reset(change: () => void, target: string) {
    change();
    dialog?.querySelector<HTMLElement>(target)?.focus();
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

{#snippet toggle(label: string, value: boolean, change: () => void, hint = '')}
  <div class="row">
    <div><strong>{label}</strong>{#if hint}<small>{hint}</small>{/if}</div>
    <button type="button" class="switch" role="switch" aria-label={label} aria-checked={value} onclick={change}><span></span></button>
  </div>
{/snippet}

{#snippet fileLocation(kind: 'notes' | 'attachments')}
  {@const location = fileLocations[kind]}
  <div class="row destination">
    <div><label for={`settings-location-${kind}`}><strong>New {kind}</strong></label></div>
    <select class="control" id={`settings-location-${kind}`} value={location.mode}
      onchange={event => setLocation(kind, { mode: event.currentTarget.value as FileLocation['mode'] })}>
      <option value="root">Vault folder</option>
      <option value="specified">Specific folder</option>
      <option value="current">Current file’s folder</option>
      {#if kind === 'attachments'}<option value="subfolder">Subfolder of current folder</option>{/if}
    </select>
  </div>
  {#if location.mode === 'specified'}
    <div class="row destination dependent">
      <div><label for={`settings-folder-${kind}`}><strong>Folder for new {kind}</strong></label><small>Path within the vault</small></div>
      <input class="control" id={`settings-folder-${kind}`} list="settings-vault-folders" type="text" spellcheck="false"
        placeholder={kind === 'notes' ? 'e.g. Inbox' : 'e.g. Assets/Attachments'} value={location.path}
        oninput={event => setLocation(kind, { path: event.currentTarget.value })} />
    </div>
  {:else if location.mode === 'subfolder'}
    <div class="row destination dependent">
      <div><label for="settings-attachment-subfolder"><strong>Subfolder name</strong></label><small>Created when needed</small></div>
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
          <section aria-labelledby="settings-open-vault">
            <h3 id="settings-open-vault">Open vault</h3>
            <div class="row"><div><strong>{workspace.kind === 'folder' ? workspace.name : workspace.kind === 'preview' ? 'Sample notes' : 'No vault open'}</strong>
              {#if workspace.kind === 'folder'}<small>{workspace.root}</small>{/if}</div></div>
          </section>
          {#if otherVaults.length}
            <section aria-labelledby="settings-other-vaults">
              <h3 id="settings-other-vaults">Other vaults on this device</h3>
              {#each otherVaults as vault (vault.root)}
                <div class="row"><div><strong>{vault.label}</strong><small>{vault.root}</small></div>
                  <button type="button" class="control" aria-label={`Open ${vault.label}`} onclick={() => onSwitchVault(vault.root)}>Open</button></div>
              {/each}
            </section>
          {/if}
          <button type="button" class="control" onclick={onOpenVault}>Open Folder as Vault…</button>
        {:else if section === 'files'}
          {#if workspace.kind === 'folder'}
            {@render fileLocation('notes')}
            {@render fileLocation('attachments')}
            <div class="row destination">
              <div><label for="settings-template-folder"><strong>Whiteboard templates folder</strong></label><small>Path within the vault</small></div>
              <input class="control" id="settings-template-folder" list="settings-vault-folders" type="text" spellcheck="false"
                placeholder={defaultTemplateFolder} value={fileLocations.templateFolder}
                oninput={event => onFileLocationsChange({ ...fileLocations, templateFolder: event.currentTarget.value })} />
            </div>
            <div class="row destination">
              <div><label for="settings-trash-destination"><strong>Deleted files</strong></label></div>
              <select class="control" id="settings-trash-destination" value={fileLocations.trash}
                onchange={event => onFileLocationsChange({ ...fileLocations, trash: event.currentTarget.value === 'vault' ? 'vault' : 'system' })}>
                <option value="system">Move to system trash</option>
                <option value="vault">Move to vault trash (.trash)</option>
              </select>
            </div>
            <div class="row destination">
              <div><label for="settings-archive-folder"><strong>Quick Archive folder</strong></label><small>Path within the vault</small></div>
              <input class="control" id="settings-archive-folder" list="settings-vault-folders" type="text" spellcheck="false"
                placeholder="e.g. Archive/Processed" value={fileLocations.archiveFolder}
                oninput={event => onFileLocationsChange({ ...fileLocations, archiveFolder: event.currentTarget.value })} />
            </div>
            <datalist id="settings-vault-folders">{#each vaultFolders as folder (folder)}<option value={folder}></option>{/each}</datalist>
          {:else}
            <p>Open a vault to choose where files go.</p>
            <button type="button" class="control" onclick={onOpenVault}>Open Folder as Vault…</button>
          {/if}
        {:else if section === 'editor'}
          {@render toggle('Live Preview', live, () => onLive(!live))}
          {@render toggle('Vim mode', modal, onVim)}
          {@render toggle('Line numbers', lineNumbers, onLineNumbers)}
          {@render toggle('Spellcheck', spellcheck, onSpellcheck)}
          <div class="row"><div><label for="settings-properties"><strong>Properties</strong></label></div>
            <select class="control" id="settings-properties" value={propertiesMode} onchange={(event) => onPropertiesMode(event.currentTarget.value as PropertyDisplay)}>
              <option value="visible">Visible</option><option value="hidden">Hidden</option><option value="source">Source</option>
            </select>
          </div>
        {:else if section === 'appearance'}
          <div class="row"><div><label for="settings-theme"><strong>Theme</strong></label><small>Applies to every vault</small></div>
            <select class="control" id="settings-theme" value={theme} onchange={(event) => onTheme(themePreference(event.currentTarget.value))}>
              <option value="system">System</option><option value="light">Light</option><option value="dark">Dark</option>
            </select>
          </div>
          <div class="row"><div><label for="settings-font-size"><strong>Text size</strong></label></div>
            <div class="size-control">
              {#if editorFontSize !== defaultFontSize}<button class="control" onclick={() => reset(() => onFontSize(defaultFontSize), '#settings-font-size')}>Reset text size</button>{/if}
              <input class="control" type="number" id="settings-font-size" min="10" max="28" step="1" value={editorFontSize}
              onchange={(event) => { const input = event.currentTarget; if (Number.isFinite(input.valueAsNumber)) onFontSize(input.valueAsNumber); void tick().then(() => input.value = String(editorFontSize)); }} /> <span aria-hidden="true">px</span></div>
          </div>
          {@render toggle('Readable line width', readableWidth, onReadableWidth)}
          {#if canResetWidth}
            <div class="row"><div><strong>Custom editor width</strong></div><button class="control" onclick={() => reset(onResetWidth, '[aria-label="Readable line width"]')}>Reset editor width</button></div>
          {/if}
          {#if workspace.kind === 'folder'}
            <div class="row"><div><label for="settings-gallery-size"><strong>Gallery card size</strong></label></div>
              <select class="control" id="settings-gallery-size" value={gallerySize} onchange={(event) => onGallerySize(gallerySizePreset(event.currentTarget.value).id)}>
                {#each gallerySizes as preset (preset.id)}<option value={preset.id}>{preset.label}</option>{/each}
              </select>
            </div>
          {/if}
          {@render toggle('Image background blending', imageBackgroundBlending, onImageBackgroundBlending, 'Applies to every vault')}
          {@render toggle('Focus mode', focusMode, onFocusMode, 'Hides the sidebar for this session')}
        {:else if section === 'shortcuts'}
          <dl>{#each shortcuts as [label, ...keys] (label)}<div><dt>{label}</dt><dd>{#each keys as key (key)}<kbd>{key}</kbd>{/each}</dd></div>{/each}</dl>
        {:else if section === 'sync'}
          {@render syncPanel()}
        {:else if section === 'ai'}
          {@render aiPanel()}
        {:else}
          <label for="html-snippet-css"><strong>HTML CSS snippet</strong></label>
          <p id="settings-css-help">Styles HTML classes in this workspace’s notes. Unsupported CSS is ignored.</p>
          <textarea id="html-snippet-css" aria-describedby="settings-css-help" rows="6" maxlength={snippetLimit} bind:value={snippetDraft} spellcheck="false" placeholder={'.example { color: teal; }'}></textarea>
          <div class="tools snippet-actions"><button class="control" onclick={onApplySnippet}>Apply HTML styles</button><span role="status">{snippetMessage}</span></div>
          {#if workspace.kind !== 'preview'}
            <div class="row sample"><div><strong>Sample notes</strong></div><button type="button" class="control" onclick={onOpenPreview}>Open</button></div>
          {/if}
        {/if}
      </div>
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
  .tabs button:hover, dialog :global(.control:hover:not(:disabled)) { background: var(--teal-wash); color: var(--ink); }
  .tabs button[aria-selected='true'] { background: var(--rail-selected); color: var(--ink); font-weight: 600; }
  .pane { min-height: 0; display: flex; flex-direction: column; }
  header { flex: none; display: flex; align-items: center; padding: 12px 22px; }
  header { justify-content: space-between; padding-bottom: 6px; }
  h2 { margin: 0; font-size: 16px; font-weight: 650; }
  .body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 6px 22px 22px; }
  /* Shared with the Sync and AI panels rendered inside this dialog. */
  dialog :global(section) { margin-bottom: 18px; }
  dialog :global(h3) { margin: 0 0 2px; font-size: 12px; font-weight: 600; color: var(--muted); }
  dialog :global(.row) { display: flex; align-items: center; justify-content: space-between; gap: 8px 18px; min-height: 48px; padding: 8px 0; }
  dialog :global(.row > div:first-child) { min-width: 0; }
  dialog :global(.row strong) { font-weight: 550; overflow-wrap: anywhere; }
  dialog :global(.row small) { display: block; margin-top: 3px; color: var(--muted); font-size: 12px; overflow-wrap: anywhere; }
  dialog :global(.row + .row) { border-top: 1px solid var(--line); }
  dialog :global(.row + .dependent) { border-top: 0; padding-inline-start: 14px; }
  strong { font-weight: 550; }
  p, small { color: var(--muted); font-size: 12px; }
  p { margin: 0 0 8px; }
  small { display: block; margin-top: 3px; }
  dialog :global(.switch) { flex: none; position: relative; width: 38px; height: 22px; border-radius: 999px; background: var(--rail-control); border: 1px solid var(--legible-rim); }
  dialog :global(.switch[aria-checked='true']) { background: var(--teal); border-color: transparent; }
  dialog :global(.switch span) { position: absolute; inset: 2px auto 2px 2px; width: 16px; border-radius: 50%; background: var(--muted); }
  dialog :global(.switch[aria-checked='true'] span) { transform: translateX(16px); background: var(--paper); }
  dialog :global(.switch:disabled), dialog :global(.control:disabled) { opacity: .6; }
  dialog :global(.control) { flex: none; min-height: 30px; border-radius: 8px; border: 1px solid var(--line); padding: 4px 10px; background: var(--rail-control); color: var(--ink); font: inherit; }
  .destination { flex-wrap: wrap; }
  .destination > .control { width: min(100%, 235px); }
  .destination > div { flex: 1 1 170px; }
  dialog :global(.control.primary) { color: var(--teal); background: var(--teal-wash); border-color: var(--ring); }
  dialog :global(.switch:focus-visible), dialog :global(.control:focus-visible) { outline: 2px solid var(--ring); outline-offset: 1px; }
  .size-control { flex: none; display: flex; align-items: center; gap: 6px; color: var(--muted); }
  .size-control input { width: 4.1em; font-variant-numeric: tabular-nums; }
  .tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .snippet-actions { margin-top: 12px; }
  .sample { margin-top: 18px; border-top: 1px solid var(--line); }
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
    header, .body { padding-inline: 12px; }
    dialog :global(.row:has(> input, > select)) { flex-wrap: wrap; }
  }
</style>
