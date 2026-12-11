<script lang="ts">
  import { tick } from 'svelte';
  import { ChevronRight, Ellipsis, FileText, Folder, FolderOpen } from 'lucide-svelte';
  import { baseName, buildVaultTree, canMove, parentPath, type VaultEntry, type VaultFolder, type VaultTreeAction } from './vault-tree';
  import type { NoteSummary } from './native';

  let { folders, notes, name, active, expanded, busy, onToggle, onOpen, onAction, onNoteDrag, onDragEnd, vim, onExit, onRefresh, onCopyLink }: {
    folders: string[]; notes: NoteSummary[]; name: string; active: string; expanded: ReadonlySet<string>; busy: boolean;
    onToggle: (path: string) => void; onOpen: (id: string, newTab?: boolean) => void; onAction: (action: VaultTreeAction) => void;
    onNoteDrag: (event: DragEvent, id: string) => void; onDragEnd: () => void;
    vim: boolean; onExit: () => void; onRefresh: () => void; onCopyLink: (path: string) => void;
  } = $props();
  const tree = $derived(buildVaultTree(folders, notes));
  const mime = 'application/x-writeback-vault-entry';
  let dragging = $state<{ path: string; entry: VaultEntry }>();
  let over = $state<string>();
  let menu = $state<{ path: string; entry: VaultEntry }>();
  let menuPanel = $state<HTMLDivElement>();
  let menuTrigger: HTMLElement | undefined;

  async function toggleMenu(event: MouseEvent | KeyboardEvent, path: string, entry: VaultEntry) {
    if (busy) return;
    event.preventDefault();
    if (menu?.path === path && event.type === 'click') { menu = undefined; return; }
    menuTrigger = event.currentTarget as HTMLElement;
    menu = { path, entry };
    await tick();
    menuPanel?.querySelector('button')?.focus();
  }
  function closeMenu() {
    menu = undefined;
    menuTrigger?.focus();
  }
  function action(value: VaultTreeAction) {
    closeMenu();
    onAction(value);
  }
  let pending: { row: HTMLButtonElement; at: number; count: string; first: boolean } | undefined;
  function keys(event: KeyboardEvent, path: string, entry: VaultEntry, noteId?: string) {
    const { key } = event;
    if (event.isComposing || event.altKey || event.metaKey || event.getModifierState('AltGraph')) { pending = undefined; return; }
    if (!event.ctrlKey && (key === 'ContextMenu' || (event.shiftKey && key === 'F10'))) {
      pending = undefined;
      void toggleMenu(event, path, entry);
      return;
    }
    const row = event.currentTarget as HTMLButtonElement;
    const now = performance.now();
    const sequence = pending?.row === row && now - pending.at < 1000 ? pending : undefined;
    pending = undefined;
    const digit = /^[1-9]$/.test(key) || (key === '0' && !!sequence?.count);
    if (vim && !event.ctrlKey && !event.shiftKey && !sequence?.first && (key === 'g' || digit)) {
      event.preventDefault();
      pending = event.repeat ? sequence : { row, at: now, count: key === 'g' ? '' : ((sequence?.count ?? '') + key).slice(0, 4), first: key === 'g' };
      return;
    }
    if (sequence?.first && key === 'g' && event.repeat) { pending = sequence; return; }
    const halfPage = vim && event.ctrlKey && !event.shiftKey && (key === 'u' || key === 'd');
    if (event.ctrlKey && !halfPage) return;
    const standard = ['Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key);
    const modal = vim && (/^[hjklG{}t-]$/.test(key) || (key === 'g' && sequence?.first));
    if (!standard && !halfPage && !modal) return;
    const motion = key;
    event.preventDefault();
    event.stopPropagation();
    if (motion === 'Escape') { onExit(); return; }
    if (motion === 't') { if (noteId && !busy && !event.repeat) onOpen(noteId, true); return; }
    const rows = [...(row.closest('.vault-tree')?.querySelectorAll<HTMLButtonElement>('[data-tree-path]') ?? [])];
    const index = rows.indexOf(row);
    const byPath = (value: string) => rows.find(item => item.dataset.treePath === value);
    const count = Number(sequence?.count) || 1;
    let next: HTMLButtonElement | undefined;
    switch (motion) {
      case 'j': case 'ArrowDown': next = rows[Math.min(rows.length - 1, index + count)]; break;
      case 'k': case 'ArrowUp': next = rows[Math.max(0, index - count)]; break;
      case 'Home': case 'g': next = rows[0]; break;
      case 'End': case 'G': next = rows.at(-1); break;
      case '-': if (path) next = byPath(parentPath(path)); break;
      case '{': case '}': {
        const candidates = motion === '}' ? rows.slice(index + 1) : rows.slice(0, index).reverse();
        next = candidates.filter(item => item.dataset.treeFolder !== undefined)[count - 1];
        break;
      }
      case 'u': case 'd': {
        const height = row.closest('.rail-inner')?.clientHeight ?? 0;
        const heightPerRow = row.getBoundingClientRect().height || 28;
        const amount = Math.max(1, Math.floor(height / heightPerRow / 2));
        next = rows[Math.max(0, Math.min(rows.length - 1, index + (motion === 'd' ? amount : -amount)))];
        break;
      }
      case 'l': case 'ArrowRight':
        if (entry === 'folder') {
          if (path && !expanded.has(path)) onToggle(path);
          else if (rows[index + 1] && parentPath(rows[index + 1].dataset.treePath!) === path) next = rows[index + 1];
        }
        break;
      case 'h': case 'ArrowLeft': {
        // Like Zed: collapse the selected directory, or its nearest open
        // ancestor, and put focus on the row that remains visible.
        let folder = entry === 'folder' ? path : parentPath(path);
        while (folder && !expanded.has(folder)) folder = parentPath(folder);
        if (folder) { onToggle(folder); next = byPath(folder); }
        else if (path) next = byPath('');
        break;
      }
    }
    next?.focus();
  }
  function start(event: DragEvent, path: string, entry: VaultEntry, id?: string) {
    if (busy || !event.dataTransfer) { event.preventDefault(); return; }
    if (id) onNoteDrag(event, id);
    event.dataTransfer.setData(mime, 'vault');
    event.dataTransfer.effectAllowed = 'move';
    dragging = { path, entry };
    menu = undefined;
  }
  function finish() { dragging = undefined; over = undefined; onDragEnd(); }
  function dragOver(event: DragEvent, parent: string) {
    if (busy || !dragging || !canMove(dragging.path, dragging.entry, parent) || !event.dataTransfer?.types.includes(mime)) {
      over = undefined;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    over = parent;
  }
  function drop(event: DragEvent, parent: string) {
    if (!dragging || busy || !canMove(dragging.path, dragging.entry, parent) || !event.dataTransfer?.types.includes(mime)) return;
    event.preventDefault();
    event.stopPropagation();
    const { path, entry } = dragging;
    finish();
    onAction({ kind: 'move', path, entry, parent });
  }
</script>

{#snippet actions(path: string, entry: VaultEntry, label: string)}
  <button class="tree-more" type="button" title={`Actions for ${label}`} aria-label={`Actions for ${label}`}
    aria-expanded={menu?.path === path} disabled={busy} onclick={(event) => toggleMenu(event, path, entry)}><Ellipsis size={15} /></button>
{/snippet}

{#snippet menuFor(path: string, noteId?: string)}
  {#if menu?.path === path}
    {@const entry = menu.entry}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions (delegate Escape and keep focus on pointer activation) -->
    <div class="tree-actions" role="group" aria-label={`${path ? baseName(path) : name} actions`} bind:this={menuPanel}
      onmousedown={(event) => { if (event.target instanceof HTMLButtonElement) event.preventDefault(); }}
      onfocusout={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) menu = undefined; }}
      onkeydown={(event) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); menu = undefined; menuTrigger?.focus(); } }}>
      {#if entry === 'folder'}
        <button onclick={() => action({ kind: 'new-note', parent: path })}>New note here…</button>
        <button onclick={() => action({ kind: 'new-folder', parent: path })}>New folder…</button>
      {/if}
      {#if !path}<button onclick={() => { closeMenu(); onRefresh(); }}>Refresh files</button>{/if}
      {#if noteId}
        <button onclick={() => { closeMenu(); onOpen(noteId, true); }}>Open in new tab</button>
        <button onclick={() => { closeMenu(); onCopyLink(path); }}>Copy wikilink</button>
      {/if}
      {#if path}
        <button onclick={() => action({ kind: 'rename', path, entry })}>Rename…</button>
        <button onclick={() => action({ kind: 'move', path, entry })}>Move to folder…</button>
        <button class="remove" onclick={() => action({ kind: 'remove', path, entry })}>Move to Trash…</button>
      {/if}
    </div>
  {/if}
{/snippet}

{#snippet branch(node: VaultFolder)}
  <ul class="tree-list">
    {#each node.folders as item (item.path)}
      {@const opened = expanded.has(item.path)}
      {@const label = baseName(item.path)}
      <li>
        <div class="tree-row" class:drop={over === item.path}>
          <button class="tree-main" data-tree-path={item.path} data-tree-folder type="button" title={item.path} draggable={!busy} aria-expanded={opened}
            onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, item.path, 'folder')} onclick={() => onToggle(item.path)}
            oncontextmenu={(event) => toggleMenu(event, item.path, 'folder')}
            ondragstart={(event) => start(event, item.path, 'folder')} ondragend={finish}
            ondragover={(event) => dragOver(event, item.path)} ondragleave={() => { if (over === item.path) over = undefined; }} ondrop={(event) => drop(event, item.path)}>
            <span class="disclosure" class:opened><ChevronRight size={12} /></span>
            {#if opened}<FolderOpen size={15} />{:else}<Folder size={15} />{/if}<span class="tree-label">{label}</span>
          </button>
          {@render actions(item.path, 'folder', label)}
        </div>
        {@render menuFor(item.path)}
        {#if opened}{@render branch(item)}{/if}
      </li>
    {/each}
    {#each node.notes as note (note.id)}
      {@const path = note.path!}
      {@const label = baseName(path)}
      <li>
        <div class="tree-row" class:current={active === note.id}>
          <button class="tree-main tree-note file-row" data-tree-path={path} type="button" title={path} draggable={!busy}
            aria-current={active === note.id ? 'page' : undefined} onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, path, 'note', note.id)}
            oncontextmenu={(event) => toggleMenu(event, path, 'note')} ondragstart={(event) => start(event, path, 'note', note.id)}
            ondragend={finish} onclick={(event) => onOpen(note.id, event.metaKey || event.ctrlKey)}><FileText size={14} /><span class="tree-label">{label}</span></button>
          {@render actions(path, 'note', label)}
        </div>
        {@render menuFor(path, note.id)}
      </li>
    {/each}
    {#if !node.folders.length && !node.notes.length}<li class="tree-empty">{node.path ? 'Empty folder' : 'No notes or folders yet'}</li>{/if}
  </ul>
{/snippet}

<nav aria-label="Vault files" class="vault-tree">
  <div class="tree-row root" class:drop={over === ''}>
    <button class="tree-main" data-tree-path="" data-tree-folder type="button" title={`${name} (vault root)`} onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, '', 'folder')}
      oncontextmenu={(event) => toggleMenu(event, '', 'folder')} onclick={(event) => toggleMenu(event, '', 'folder')}
      aria-expanded={menu?.path === ''} ondragover={(event) => dragOver(event, '')} ondragleave={() => { if (over === '') over = undefined; }} ondrop={(event) => drop(event, '')}>
      <FolderOpen size={15} /><span class="tree-label">{name}</span>
    </button>
    {@render actions('', 'folder', name)}
  </div>
  {@render menuFor('')}
  {@render branch(tree)}
</nav>

<style>
  .vault-tree { padding-bottom: 6px; }
  .tree-list { list-style: none; padding: 0; margin: 0; }
  .tree-list .tree-list { padding-inline-start: 10px; margin-inline-start: 6px; border-inline-start: 1px solid var(--line); }
  .tree-row { display: flex; align-items: stretch; position: relative; border-radius: 7px; }
  .tree-row:hover, .tree-row:focus-within { background: color-mix(in srgb, currentColor 7%, transparent); }
  .tree-row.current { background: color-mix(in srgb, var(--teal) 15%, transparent); }
  .tree-row.drop { outline: 1px solid var(--teal); background: color-mix(in srgb, var(--teal) 21%, transparent); }
  .tree-main, .tree-more, .tree-actions button { background: none; border: 0; color: inherit; font: inherit; border-radius: 7px; cursor: pointer; }
  .tree-main { min-width: 0; flex: 1; display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 3px 4px; text-align: start; }
  .tree-main :global(svg), .tree-more :global(svg) { flex-shrink: 0; }
  .tree-main.tree-note { padding-inline-start: 19px; width: auto; }
  .root { font-weight: 600; }
  .root .tree-main { padding-inline-start: 7px; }
  .tree-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .disclosure { display: inline-flex; }
  .disclosure.opened { rotate: 90deg; }
  .tree-more { display: grid; place-items: center; width: 25px; padding: 0; opacity: 0; flex: none; }
  .root .tree-more, .tree-row:hover .tree-more, .tree-row:focus-within .tree-more, .tree-more[aria-expanded='true'] { opacity: 1; }
  .tree-more:hover, .tree-more:focus-visible, .tree-actions button:hover, .tree-actions button:focus-visible { background: color-mix(in srgb, currentColor 12%, transparent); }
  .tree-actions { display: grid; margin: 2px 0 4px 5px; padding: 4px; border: 1px solid var(--line); border-radius: 8px; }
  .tree-actions button { text-align: start; padding: 5px 8px; }
  .tree-actions .remove { color: var(--danger, #ba4451); }
  .tree-empty { padding: 5px 8px; opacity: .7; font-size: .9em; }
</style>
