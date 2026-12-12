<script lang="ts">
  import { ChevronRight, Ellipsis, FileText, Folder, FolderOpen, Paperclip } from 'lucide-svelte';
  import { baseName, buildVaultTree, canMove, containsPath, parentPath, topLevelTargets, treeRange, visibleTargets, type VaultEntry, type VaultFolder, type VaultTarget, type VaultTreeAction } from './vault-tree';
  import type { NoteSummary } from './native';

  let { folders, notes, name, active, expanded, busy, onToggle, onOpen, onAction, vim, onExit, onMenu }: {
    folders: string[]; notes: NoteSummary[]; name: string; active: string; expanded: ReadonlySet<string>; busy: boolean;
    onToggle: (path: string) => void; onOpen: (id: string, newTab?: boolean, focus?: boolean) => void; onAction: (action: VaultTreeAction) => void;
    vim: boolean; onExit: () => void;
    onMenu: (event: MouseEvent | KeyboardEvent, path: string, entry: VaultEntry, noteId?: string, selection?: VaultTarget[]) => void;
  } = $props();
  const tree = $derived(buildVaultTree(folders, notes));
  const visible = $derived(visibleTargets(tree, expanded));
  const mac = /Mac/.test(navigator.platform);
  const mime = 'application/x-writeback-vault-entry';
  let selected = $state.raw<ReadonlySet<string>>(new Set());
  const selectedItems = $derived(visible.filter(item => selected.has(item.path)));
  let anchor = $state('');
  let visual = $state(false);
  let dragging = $state.raw<VaultTarget[]>();
  let over = $state<string>();

  // Never apply an operation to a selection the user can no longer see.
  $effect(() => {
    if (selectedItems.length !== selected.size) selected = new Set(selectedItems.map(item => item.path));
    if (anchor && !visible.some(item => item.path === anchor)) { anchor = ''; visual = false; }
    if (!selectedItems.length) visual = false;
  });

  function clearSelection(path = '') { selected = new Set(); anchor = path; visual = false; }
  function selectRange(path: string, from = path) {
    if (!path) return;
    anchor ||= from || path;
    selected = new Set(treeRange(visible, anchor, path));
  }
  function toggle(path: string, includeAnchor = false) {
    if (!path) return;
    const next = new Set(selected);
    if (includeAnchor && !next.size && anchor && anchor !== path) next.add(anchor);
    if (next.has(path)) next.delete(path); else next.add(path);
    selected = next;
    anchor = path;
    visual = false;
  }
  function activate(event: MouseEvent, path: string, entry: VaultEntry, noteId?: string) {
    if (busy) return;
    if (event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey) {
      selectRange(path);
      event.currentTarget instanceof HTMLElement && event.currentTarget.focus();
      return;
    }
    if (event.altKey && !event.getModifierState('AltGraph') && !event.metaKey && !event.ctrlKey) {
      toggle(path, true);
      event.currentTarget instanceof HTMLElement && event.currentTarget.focus();
      return;
    }
    if (visual && !event.metaKey && !event.ctrlKey) { selectRange(path); return; }
    clearSelection(path);
    if (entry === 'folder') onToggle(path);
    else if (noteId) onOpen(noteId, event.metaKey || event.ctrlKey);
  }
  function targets(path: string, entry: VaultEntry, noteId?: string) {
    return selected.has(path) ? selectedItems : [{ path, entry, noteId }];
  }
  function showMenu(event: MouseEvent | KeyboardEvent, path: string, entry: VaultEntry, noteId?: string) {
    event.preventDefault();
    if (busy) return;
    const group = targets(path, entry, noteId);
    if (!selected.has(path)) clearSelection(path);
    onMenu(event, path, entry, noteId, group.length > 1 ? group : undefined);
  }
  let pending: { row: HTMLButtonElement; at: number; count: string; first: boolean } | undefined;
  function keys(event: KeyboardEvent, path: string, entry: VaultEntry, noteId?: string) {
    const { key } = event;
    if (busy || event.isComposing || event.altKey || event.getModifierState('AltGraph')) { pending = undefined; return; }
    const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
    const plain = !event.metaKey && !event.ctrlKey;
    if (mod && !event.shiftKey && key.toLowerCase() === 'a') {
      event.preventDefault(); event.stopPropagation();
      selected = new Set(visible.map(item => item.path)); anchor = path || visible[0]?.path || ''; visual = false;
      return;
    }
    if (plain && (key === 'ContextMenu' || (event.shiftKey && key === 'F10'))) {
      pending = undefined;
      showMenu(event, path, entry, noteId);
      return;
    }
    if (plain && (key === 'Delete' || key === 'F2' || key === ' ' || (mac && key === 'Backspace') || (vim && (key === 'v' || key === 'V')))) {
      event.preventDefault(); event.stopPropagation();
      pending = undefined;
      if (!path || event.repeat) return;
      const group = targets(path, entry, noteId);
      if (key === ' ') toggle(path);
      else if (key === 'v' || key === 'V') {
        if (visual) visual = false;
        else { visual = true; anchor = path; selected = new Set([path]); }
      } else if (key === 'F2') {
        if (group.length === 1) onAction({ kind: 'rename', path, entry });
      } else {
        onAction(group.length > 1 ? { kind: 'remove-many', items: group } : { kind: 'remove', path, entry });
      }
      return;
    }
    const row = event.currentTarget as HTMLButtonElement;
    const now = performance.now();
    const sequence = pending?.row === row && now - pending.at < 1000 ? pending : undefined;
    pending = undefined;
    const digit = /^[1-9]$/.test(key) || (key === '0' && !!sequence?.count);
    if (vim && plain && !event.shiftKey && !sequence?.first && (key === 'g' || digit)) {
      event.preventDefault();
      pending = event.repeat ? sequence : { row, at: now, count: key === 'g' ? '' : ((sequence?.count ?? '') + key).slice(0, 4), first: key === 'g' };
      return;
    }
    if (sequence?.first && key === 'g' && event.repeat) { pending = sequence; return; }
    const halfPage = vim && event.ctrlKey && !event.metaKey && !event.shiftKey && (key === 'u' || key === 'd');
    const peek = mod && !event.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown');
    if (!plain && !halfPage && !peek) return;
    const standard = ['Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key);
    const modal = vim && (/^[hjklG{}t-]$/.test(key) || (key === 'g' && sequence?.first));
    if (!standard && !halfPage && !modal) return;
    const motion = key;
    event.preventDefault();
    event.stopPropagation();
    if (motion === 'Escape') { if (selected.size || visual) clearSelection(path); else onExit(); return; }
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
    if (next) {
      const nextPath = next.dataset.treePath!;
      const shiftRange = event.shiftKey && ['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(motion);
      if (shiftRange && !selected.size) anchor = path;
      if (shiftRange || visual) selectRange(nextPath || visible[0]?.path || '', path);
      else if (!selected.size) anchor = nextPath;
      next.focus();
      if (peek) {
        const target = visible.find(item => item.path === nextPath);
        if (target?.noteId) onOpen(target.noteId, false, false);
      }
    }
  }
  function start(event: DragEvent, path: string, entry: VaultEntry) {
    if (busy || !event.dataTransfer) { event.preventDefault(); return; }
    event.dataTransfer.setData(mime, 'vault');
    event.dataTransfer.effectAllowed = 'move';
    if (!selected.has(path)) clearSelection(path);
    dragging = topLevelTargets(targets(path, entry));
  }
  function finish() { dragging = undefined; over = undefined; }
  function canDrop(parent: string) {
    return dragging?.some(item => canMove(item.path, item.entry, parent)) && !dragging.some(item => item.entry === 'folder' && containsPath(item.path, parent));
  }
  function dragOver(event: DragEvent, parent: string) {
    if (busy || !canDrop(parent) || !event.dataTransfer?.types.includes(mime)) {
      over = undefined;
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    over = parent;
  }
  function drop(event: DragEvent, parent: string) {
    if (!dragging || busy || !canDrop(parent) || !event.dataTransfer?.types.includes(mime)) return;
    event.preventDefault();
    event.stopPropagation();
    const items = dragging;
    finish();
    onAction(items.length > 1 ? { kind: 'move-many', items, parent } : { kind: 'move', path: items[0].path, entry: items[0].entry, parent });
  }
</script>

{#snippet actions(path: string, entry: VaultEntry, label: string, noteId?: string)}
  <button class="tree-more" type="button" title={`Actions for ${label}`} aria-label={`Actions for ${label}`}
    aria-haspopup="menu" disabled={busy} onclick={(event) => showMenu(event, path, entry, noteId)}><Ellipsis size={15} /></button>
{/snippet}

{#snippet branch(node: VaultFolder)}
  <ul class="tree-list">
    {#each node.folders as item (item.path)}
      {@const opened = expanded.has(item.path)}
      {@const label = baseName(item.path)}
      <li>
        <div class="tree-row" class:marked={selected.has(item.path)} class:drop={over === item.path}>
          <button class="tree-main" data-tree-path={item.path} data-tree-folder type="button" title={item.path} draggable={!busy} aria-expanded={opened} aria-pressed={selected.size ? selected.has(item.path) : undefined}
            onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, item.path, 'folder')} onclick={(event) => activate(event, item.path, 'folder')}
            oncontextmenu={(event) => showMenu(event, item.path, 'folder')}
            ondragstart={(event) => start(event, item.path, 'folder')} ondragend={finish}
            ondragover={(event) => dragOver(event, item.path)} ondragleave={() => { if (over === item.path) over = undefined; }} ondrop={(event) => drop(event, item.path)}>
            <span class="disclosure" class:opened><ChevronRight size={12} /></span>
            {#if opened}<FolderOpen size={15} />{:else}<Folder size={15} />{/if}<span class="tree-label">{label}</span>
          </button>
          {@render actions(item.path, 'folder', label)}
        </div>
        {#if opened}{@render branch(item)}{/if}
      </li>
    {/each}
    {#each node.notes as note (note.id)}
      {@const path = note.path!}
      {@const label = baseName(path)}
      <li>
        <div class="tree-row" class:current={active === note.id} class:marked={selected.has(path)}>
          <button class="tree-main tree-note file-row" data-tree-path={path} type="button" title={path} draggable={!busy} aria-pressed={selected.size ? selected.has(path) : undefined}
            aria-current={active === note.id ? 'page' : undefined} onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, path, 'note', note.id)}
            oncontextmenu={(event) => showMenu(event, path, 'note', note.id)} ondragstart={(event) => start(event, path, 'note')}
            ondragend={finish} onclick={(event) => activate(event, path, 'note', note.id)}>{#if note.attachment}<Paperclip size={14} />{:else}<FileText size={14} />{/if}<span class="tree-label">{label}</span></button>
          {@render actions(path, 'note', label, note.id)}
        </div>
      </li>
    {/each}
    {#if !node.folders.length && !node.notes.length}<li class="tree-empty">{node.path ? 'Empty folder' : 'No notes or folders yet'}</li>{/if}
  </ul>
{/snippet}

<nav aria-label="Vault files" class="vault-tree">
  <div class="tree-row root" class:drop={over === ''}>
    <button class="tree-main" data-tree-path="" data-tree-folder type="button" title={`${name} (vault root)`} onblur={() => { pending = undefined; }} onkeydown={(event) => keys(event, '', 'folder')}
      oncontextmenu={(event) => showMenu(event, '', 'folder')} onclick={(event) => showMenu(event, '', 'folder')}
      aria-haspopup="menu" ondragover={(event) => dragOver(event, '')} ondragleave={() => { if (over === '') over = undefined; }} ondrop={(event) => drop(event, '')}>
      <FolderOpen size={15} /><span class="tree-label">{name}</span>
    </button>
    {@render actions('', 'folder', name)}
  </div>
  <div class="tree-selection" class:shown={selectedItems.length > 0} role="status">{#if selectedItems.length}{visual ? 'Visual · ' : ''}{selectedItems.length} selected{/if}</div>
  {@render branch(tree)}
</nav>

<style>
  .vault-tree { padding-bottom: 6px; }
  .tree-list { list-style: none; padding: 0; margin: 0; }
  .tree-list .tree-list { padding-inline-start: 10px; margin-inline-start: 6px; border-inline-start: 1px solid var(--line); }
  .tree-row { display: flex; align-items: stretch; position: relative; border-radius: 7px; }
  .tree-row:hover, .tree-row:focus-within { background: var(--rail-hover); }
  .tree-row.current { background: var(--rail-selected); }
  .tree-row.current:is(:hover, :focus-within) { background: var(--rail-selected-hover); }
  .tree-row.marked { background: color-mix(in srgb, var(--rail-selected) 80%, var(--teal) 20%); box-shadow: inset 2px 0 var(--teal); }
  .tree-selection.shown { color: var(--rail-muted); font-size: 11px; padding: 3px 7px 5px; }
  .tree-row:has(.tree-main:active) { background: var(--rail-pressed); }
  .tree-row.drop { outline: 1px solid var(--teal); background: color-mix(in srgb, var(--teal) 21%, transparent); }
  .tree-main, .tree-more { background: none; border: 0; color: inherit; font: inherit; border-radius: 7px; cursor: pointer; }
  .tree-main { min-width: 0; flex: 1; display: flex; align-items: center; gap: 6px; min-height: 28px; padding: 3px 4px; text-align: start; }
  .tree-main :global(svg), .tree-more :global(svg) { flex-shrink: 0; }
  .tree-main.tree-note { padding-inline-start: 19px; width: auto; }
  .root { font-weight: 600; }
  .root .tree-main { padding-inline-start: 7px; }
  .tree-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .disclosure { display: inline-flex; }
  .disclosure.opened { rotate: 90deg; }
  .tree-more { display: grid; place-items: center; width: 25px; padding: 0; opacity: 0; flex: none; }
  .root .tree-more, .tree-row:hover .tree-more, .tree-row:focus-within .tree-more { opacity: 1; }
  .tree-more:hover, .tree-more:focus-visible { background: color-mix(in srgb, currentColor 12%, transparent); }
  .tree-empty { padding: 5px 8px; opacity: .7; font-size: .9em; }
</style>
