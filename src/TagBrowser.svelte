<script lang="ts">
  import { onMount } from 'svelte';
  import { ChevronRight, Hash, X } from 'lucide-svelte';
  import { desktop, type TagCount } from './native';
  import { dismissBackdrop } from './dismiss-backdrop';

  let { drafts, choose, dismiss }: { drafts: () => Record<string, string>; choose: (tag: string) => void; dismiss: () => void } = $props();
  type Branch = TagCount & { children: Branch[] };
  let dialog: HTMLDialogElement;
  let tags = $state<TagCount[]>([]);
  let filter = $state('');
  let collapsed = $state.raw(new Set<string>());
  let status = $state('Loading tags…');
  const tree = $derived.by(() => {
    const roots: Branch[] = [];
    const index = new Map<string, Branch>();
    const needle = filter.trim().replace(/^#/, '').toLowerCase();
    for (const tag of tags) {
      const key = tag.name.toLowerCase();
      index.set(key, { ...tag, children: [] });
    }
    for (const [key, branch] of index) {
      if (needle && !key.includes(needle)) continue;
      const parent = index.get(key.slice(0, key.lastIndexOf('/')));
      if (parent && (!needle || parent.name.toLowerCase().includes(needle))) parent.children.push(branch);
      else roots.push(branch);
    }
    return roots;
  });

  function toggle(path: string) {
    const next = new Set(collapsed);
    if (!next.delete(path)) next.add(path);
    collapsed = next;
  }
  onMount(() => {
    let mounted = true;
    dialog.showModal();
    void desktop.tags(drafts()).then(result => { if (mounted) { tags = result; status = ''; } })
      .catch(reason => { if (mounted) status = `Could not list tags: ${reason}`; });
    return () => { mounted = false; };
  });
</script>

{#snippet rows(items: Branch[])}
  <ul>
    {#each items as item (item.name)}
      {@const opened = !collapsed.has(item.name)}
      <li>
        <div class="tag-row">
          {#if item.children.length}
            <button type="button" class="tag-toggle" class:opened aria-expanded={opened} aria-label={`${opened ? 'Collapse' : 'Expand'} #${item.name}`} onclick={() => toggle(item.name)}><ChevronRight size={14} /></button>
          {:else}<span class="tag-toggle"><Hash size={12} /></span>{/if}
          <button type="button" class="tag-select" aria-label={`Find #${item.name}`} onclick={() => choose(item.name)}><span>#{item.name}</span><small>{item.count}</small></button>
        </div>
        {#if item.children.length && opened}{@render rows(item.children)}{/if}
      </li>
    {/each}
  </ul>
{/snippet}

<dialog class="picker legible tag-browser" aria-label="Browse tags" bind:this={dialog} use:dismissBackdrop={dismiss} oncancel={(event) => { event.preventDefault(); dismiss(); }}>
  <div class="picker-input"><Hash size={18} /><input placeholder="Filter tags…" aria-label="Filter tags" bind:value={filter} /><button class="icon-button" aria-label="Close tags" onclick={dismiss}><X size={15} /></button></div>
  <div class="tag-results">
    {#if status}<p role="status">{status}</p>
    {:else if tree.length}{@render rows(tree)}
    {:else}<p role="status">{filter.trim() ? 'No matching tags.' : 'No tags yet. Add #tag to a note or use a YAML tags list.'}</p>{/if}
  </div>
</dialog>

<style>
  .tag-results { max-height: min(460px, 60vh); overflow: auto; padding: 8px; }
  ul { list-style: none; margin: 0; padding: 0; }
  ul ul { margin-inline-start: 14px; padding-inline-start: 5px; border-inline-start: 1px solid var(--line); }
  .tag-row { display: flex; align-items: center; min-height: 31px; border-radius: 6px; }
  .tag-row:hover, .tag-row:focus-within { background: var(--teal-wash); }
  .tag-toggle { display: grid; place-items: center; width: 25px; flex: none; color: var(--muted); }
  .tag-toggle.opened :global(svg) { rotate: 90deg; }
  .tag-select { display: flex; flex: 1; min-width: 0; gap: .75em; justify-content: space-between; padding: 5px 8px 5px 0; text-align: start; color: var(--teal); }
  .tag-select span { overflow-wrap: anywhere; }
  .tag-select small, p { color: var(--muted); }
</style>
