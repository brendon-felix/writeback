<script lang="ts">
  import TableGrid from './TableGrid.svelte';
  import { appendDelimitedColumn, appendDelimitedRow, editDelimitedCell, parseDelimited, type Delimiter } from './delimited-table';

  let { text, delimiter, onedit }: { text: string; delimiter: Delimiter; onedit: (text: string) => void } = $props();
  let grid: ReturnType<typeof TableGrid> | undefined = $state();
  const parsed = $derived.by(() => {
    try {
      const table = parseDelimited(text, delimiter, 10_001);
      if (table.rows.length > 10_000) throw Error('This file has too many rows for the grid. Open Source to edit it.');
      return { table, values: table.rows.map(row => row.cells.map(cell => cell.value)) };
    } catch (reason) { return { problem: String(reason instanceof Error ? reason.message : reason) }; }
  });

  export function focus(cell = true) { grid?.focus(cell); }
</script>

{#if parsed.table && parsed.values}
  {@const table = parsed.table}
  <TableGrid bind:this={grid} rows={parsed.values} columns={table.columns}
    onchange={(row, col, value) => onedit(editDelimitedCell(text, table.rows[row], col, value.replace(/\r\n|\r|\n/g, table.newline), delimiter))}
    onaddrow={table.rows.length < 10_000 ? () => onedit(appendDelimitedRow(text, table, delimiter)) : undefined}
    onaddcolumn={table.columns < 200 ? () => onedit(appendDelimitedColumn(text, table, delimiter)) : undefined} />
{:else}
  <p role="alert">{parsed.problem}</p>
{/if}

<style>p { padding: 8px 16px; color: var(--muted); }</style>
