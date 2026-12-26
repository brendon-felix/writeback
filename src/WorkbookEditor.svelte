<script lang="ts">
  import TableGrid from './TableGrid.svelte';
  import { openWorkbook, type WorkbookSession } from './workbook-session.svelte';

  let { root, path, modifiedMs, session, onloaded, ondiscard }: {
    root: string; path: string; modifiedMs: number;
    session?: WorkbookSession; onloaded: (session: WorkbookSession) => void; ondiscard: () => void;
  } = $props();
  let selected = $state(0);
  let extent = $state(0);
  let loading = $state(true);
  let problem = $state('');
  let confirmingDiscard = $state(false);
  let grid: ReturnType<typeof TableGrid> | undefined = $state();

  $effect(() => {
    const source = path, vault = root, stamp = modifiedMs;
    if (session && (session.modifiedMs === stamp || session.dirty || session.saving)) { loading = false; return; }
    let cancelled = false;
    loading = true;
    problem = '';
    void openWorkbook(vault, source, stamp).then(workbook => {
      if (!cancelled) { selected = Math.min(selected, workbook.book.sheets.length - 1); onloaded(workbook); }
    }).catch(error => { if (!cancelled) problem = String(error instanceof Error ? error.message : error); })
      .finally(() => { if (!cancelled) loading = false; });
    return () => { cancelled = true; };
  });

  const content = $derived.by(() => {
    if (!session) return {};
    void session.version;
    void extent;
    try { return { data: session.book.grid(selected) }; }
    catch (error) { return { error: String(error instanceof Error ? error.message : error) }; }
  });

  function expand(state: WorkbookSession, axis: 'row' | 'column') {
    state.book.expand(selected, axis);
    extent++;
  }

  export function focus(cell = true) { grid?.focus(cell); }
</script>

<div class="workbook">
  {#if loading}<p role="status">Loading workbook…</p>
  {:else if problem}<p role="alert">{problem}</p>
  {:else if session}
    {@const state = session}
    <div class="workbook-tools">
      <label>Sheet <select bind:value={selected} aria-label="Worksheet">
        {#each state.book.sheets as sheet, index (sheet.path)}<option value={index}>{sheet.name}</option>{/each}
      </select></label>
      <button type="button" disabled={!state.dirty || state.saving} onclick={() => state.flush()}>Save workbook</button>
      <span role="status">{state.saving ? 'Saving…' : state.dirty ? 'Unsaved changes' : content.data?.locked ? 'Read-only sheet' : 'Saved'}</span>
      {#if content.data?.limited}<span>Large sheet · showing first 10,000 rows and 200 columns</span>{/if}
      {#if state.dirty && !state.saving}
        {#if confirmingDiscard}
          <button type="button" onclick={() => { confirmingDiscard = false; ondiscard(); }}>Confirm discard</button>
          <button type="button" onclick={() => confirmingDiscard = false}>Cancel</button>
        {:else}<button type="button" onclick={() => confirmingDiscard = true}>Discard changes…</button>{/if}
      {/if}
    </div>
    {#if state.problem}<p role="alert">{state.problem}</p>{/if}
    {#if content.data}
      {@const data = content.data}
      {#key selected}
        <TableGrid bind:this={grid} rows={data.rows} columns={data.columns} readonly={data.readonly}
          onaddrow={!data.locked && data.rows.length < 10_000 ? () => expand(state, 'row') : undefined}
          onaddcolumn={!data.locked && data.columns < 200 ? () => expand(state, 'column') : undefined}
          onchange={(row, col, value) => state.edit(selected, row, col, value)} />
      {/key}
    {:else if content.error}<p role="alert">{content.error}</p>{/if}
  {/if}
</div>

<style>
  .workbook { height: 100%; min-height: 0; display: flex; flex-direction: column; }
  .workbook :global(.table-grid) { flex: 1; height: auto; }
  .workbook-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 8px 12px 0; }
  .workbook-tools, p { font-size: 13px; color: var(--muted); }
  p { padding: 0 12px; }
  p[role='alert'] { color: var(--danger); }
  select, button { padding: 5px 8px; border: 1px solid var(--line); border-radius: 6px; background: var(--raised); color: var(--ink); }
  button:disabled { opacity: .5; }
</style>
