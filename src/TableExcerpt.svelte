<script lang="ts">
  import { columnName } from './delimited-table';
  let { rows, label }: { rows: readonly (readonly string[])[]; label?: string } = $props();
  const columns = $derived(Math.min(5, Math.max(0, ...rows.map(row => row.length))));
</script>

{#if columns}
  <span class="table-excerpt" aria-hidden="true">
    {#if label}<span class="sheet-label">{label}</span>{/if}
    <span class="table-rows" style:grid-template-columns={`repeat(${columns}, minmax(0, 1fr))`}>
      {#each { length: columns } as _, c}<span class="column">{columnName(c)}</span>{/each}
      {#each rows.slice(0, 6) as row}
        {#each { length: columns } as _, c}<span>{row[c] ?? ''}</span>{/each}
      {/each}
    </span>
  </span>
{/if}

<style>
  .table-excerpt { display: block; min-width: 0; overflow: hidden; border: 1px solid var(--line); border-radius: 6px; color: var(--ink); font-size: 11px; }
  .table-rows { display: grid; gap: 1px; background: var(--line); }
  .table-rows > span { min-width: 0; padding: 3px 4px; background: var(--raised); white-space: pre; overflow: hidden; text-overflow: ellipsis; }
  .table-rows .column, .sheet-label { background: var(--raised); color: var(--muted); font-weight: 600; }
  .table-rows .column { text-align: center; }
  .sheet-label { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; padding: 3px 6px; border-bottom: 1px solid var(--line); }
</style>
