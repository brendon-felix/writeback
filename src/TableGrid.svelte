<script lang="ts">
  import { tick } from 'svelte';
  import { columnName } from './delimited-table';

  let { rows, columns, onchange, onaddrow, onaddcolumn, readonly = () => false }: {
    rows: readonly (readonly string[])[]; columns: number;
    onchange: (row: number, column: number, value: string) => void;
    onaddrow?: () => void; onaddcolumn?: () => void;
    readonly?: (row: number, column: number) => boolean;
  } = $props();
  const pageSize = 40;
  let page = $state(0);
  let frame: HTMLDivElement;
  const last = $derived(Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const start = $derived(Math.min(page, last) * pageSize);
  const shown = $derived(rows.slice(start, start + pageSize));

  /** Without `cell`, the table has focus but no cell is being edited, like a note without a caret. */
  export function focus(cell = true) {
    ((cell && frame?.querySelector<HTMLTextAreaElement>('textarea')) || frame)?.focus({ preventScroll: true });
  }

  function enter(event: KeyboardEvent) {
    if (event.target !== frame || !['Enter', 'ArrowDown', 'ArrowRight'].includes(event.key) || event.isComposing ||
        event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    focus();
  }

  async function addRow() {
    onaddrow?.();
    await tick();
    page = last;
    await tick();
    frame?.querySelector<HTMLTextAreaElement>(`[data-cell="${rows.length - 1}:0"]`)?.focus();
  }

  async function move(event: KeyboardEvent, row: number, col: number) {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    if (row + 1 >= rows.length) return;
    page = Math.floor((row + 1) / pageSize);
    await tick();
    frame?.querySelector<HTMLTextAreaElement>(`[data-cell="${row + 1}:${col}"]`)?.focus();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions (Enter or an arrow starts editing the first cell) -->
<div class="table-grid" bind:this={frame} role="group" aria-label="Spreadsheet" tabindex="-1" onkeydown={enter}>
  <div class="table-tools">
    {#if onaddrow}<button type="button" onclick={addRow}>Add row</button>{/if}
    {#if onaddcolumn}<button type="button" onclick={onaddcolumn}>Add column</button>{/if}
    <span>{rows.length} {rows.length === 1 ? 'row' : 'rows'} · {columns} {columns === 1 ? 'column' : 'columns'}</span>
    {#if last}
      <button type="button" disabled={start === 0} onclick={() => page = Math.floor(start / pageSize) - 1}>Previous rows</button>
      <button type="button" disabled={start / pageSize === last} onclick={() => page = Math.floor(start / pageSize) + 1}>Next rows</button>
    {/if}
  </div>
  {#if shown.length}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard scrolling) -->
    <div class="table-viewport" tabindex="0" role="region" aria-label="Table cells">
      <table aria-label="Editable cells">
        <thead><tr><th></th>{#each { length: columns } as _, c}<th scope="col">{columnName(c)}</th>{/each}</tr></thead>
        <tbody>
          {#each shown as row, r (start + r)}
            <tr><th scope="row">{start + r + 1}</th>
              {#each { length: columns } as _, c}
                <td><textarea rows={1} aria-label={`${columnName(c)}${start + r + 1}`} data-cell={`${start + r}:${c}`}
                  value={row[c] ?? ''} readonly={readonly(start + r, c)} spellcheck="false"
                  oninput={event => onchange(start + r, c, event.currentTarget.value)} onkeydown={event => move(event, start + r, c)}></textarea></td>
              {/each}
            </tr>
          {/each}
        </tbody>
      </table>
    </div>
  {/if}
</div>

<style>
  .table-grid { display: grid; align-content: start; gap: 8px; min-height: 0; min-width: 0; height: 100%; padding: 8px 12px 12px; grid-template-rows: auto minmax(0, 1fr); }
  .table-grid:focus { outline: none; }
  .table-tools { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; color: var(--muted); font-size: 12px; }
  .table-tools button { padding: 5px 9px; border: 1px solid var(--line); border-radius: 6px; }
  .table-tools button:enabled:hover { background: var(--inset); }
  .table-tools button:disabled { opacity: .5; }
  .table-viewport { overflow: auto; }
  table { border-collapse: separate; border-spacing: 0; color: var(--ink); font-size: 13px; }
  th, td { padding: 0; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); }
  thead th { position: sticky; top: 0; z-index: 1; border-top: 1px solid var(--line); }
  th:first-child { border-left: 1px solid var(--line); }
  th { padding: 4px 8px; background: var(--inset); color: var(--muted); font-weight: 500; text-align: center; }
  textarea { display: block; width: 132px; min-height: 28px; padding: 4px 6px; border: 0; resize: none; background: transparent; color: inherit; font: inherit; white-space: pre; }
  textarea:focus { outline: 1px solid var(--accent); outline-offset: -1px; background: var(--raised); }
  textarea[readonly] { color: var(--muted); }
</style>
