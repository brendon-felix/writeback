<script lang="ts">
  import { onMount } from 'svelte';
  import { X } from 'lucide-svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import type { NoteSummary } from './native';
  import { inspectNote, navigatorLimits, scanBacklinks, type BacklinkScan, type NavigatorMode, type NavigatorRead, type NoteLinkResolver } from './note-navigator';

  let { mode, noteId, noteTitle, text, notes, resolve, read, jump, follow, dismiss }: {
    mode: NavigatorMode;
    noteId: string;
    noteTitle: string;
    text: string;
    notes: readonly NoteSummary[];
    resolve: NoteLinkResolver;
    read: NavigatorRead;
    jump: (id: string, position: number) => void;
    follow: (id: string, heading?: string) => void;
    dismiss: () => void;
  } = $props();

  const sections: { id: NavigatorMode; title: string }[] = [
    { id: 'outline', title: 'Outline' }, { id: 'outgoing', title: 'Outgoing links' }, { id: 'backlinks', title: 'Backlinks' },
  ];
  const dialogId = $props.id();
  let dialog: HTMLDialogElement;
  let selected = $state<NavigatorMode>();
  const section = $derived(selected ?? mode);
  const inspection = $derived(section === 'backlinks' ? undefined : inspectNote(text));
  let backlinks = $state.raw<BacklinkScan>();
  let scanError = $state(false);

  $effect(() => {
    if (section !== 'backlinks') return;
    const controller = new AbortController();
    backlinks = undefined;
    scanError = false;
    void scanBacklinks(noteId, notes, read, resolve, controller.signal).then(result => {
      if (!controller.signal.aborted) backlinks = result;
    }).catch(() => {
      if (!controller.signal.aborted) scanError = true;
    });
    return () => controller.abort();
  });

  onMount(() => {
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    return () => { if (dialog.open) dialog.close(); };
  });

  function close(action?: () => void) {
    if (!dialog.open) return;
    dialog.close();
    dismiss();
    action?.();
  }
</script>

<dialog bind:this={dialog} aria-labelledby={`${dialogId}-title`} use:dismissBackdrop={() => close()} oncancel={(event) => { event.preventDefault(); close(); }}>
  <header>
    <div class="title">
      <h2 id={`${dialogId}-title`}>Note navigator</h2>
      <p>{noteTitle}</p>
    </div>
    <button class="close" type="button" aria-label="Close note navigator" onclick={() => close()}><X size={18} /></button>
  </header>
  <div class="sections" role="group" aria-label="Navigator views">
    {#each sections as item (item.id)}
      <button type="button" aria-pressed={section === item.id} onclick={() => { selected = item.id; }}>{item.title}</button>
    {/each}
  </div>
  <div class="results">
    {#if section === 'backlinks'}
      <p>Checks up to {navigatorLimits.sources} other workspace or capture notes in catalog order and shows up to {navigatorLimits.matches} matches. Notes over {navigatorLimits.characters.toLocaleString()} characters are skipped.</p>
      {#if scanError}
        <p role="status">Could not scan for backlinks.</p>
      {:else if !backlinks}
        <p role="status">Checking notes for backlinks…</p>
      {:else}
        <p role="status">
          {backlinks.matches.length ? `Found ${backlinks.matches.length} ${backlinks.matches.length === 1 ? 'link' : 'links'} in the notes checked.` : 'No links found in the notes checked.'}
          {backlinks.scanned} checked.{backlinks.failed ? ` ${backlinks.failed} unreadable.` : ''}{backlinks.oversized ? ` ${backlinks.oversized} too large.` : ''}
          {backlinks.limited ? ' Scan limits reached; results may be incomplete.' : ''}
        </p>
        {#if backlinks.matches.length}
          <ul>
            {#each backlinks.matches as match (`${match.id}:${match.position}`)}
              <li><button class="row" type="button" onclick={() => close(() => jump(match.id, match.position))}>
                <span>{match.title}</span><small>Line {match.line} · {match.label}</small>
              </button></li>
            {/each}
          </ul>
        {/if}
      {/if}
    {:else if text.length > navigatorLimits.characters}
      <p role="status">Notes over {navigatorLimits.characters.toLocaleString()} characters are too large to inspect here.</p>
    {:else if inspection}
      {#if inspection.truncated}<p role="status">Showing up to {navigatorLimits.rows} entries per view.</p>{/if}
      {#if section === 'outline'}
        {#if inspection.headings.length}
          <ul>
            {#each inspection.headings as heading (heading.position)}
              <li><button class="row outline" style:--depth={heading.level - 1} type="button" onclick={() => close(() => jump(noteId, heading.position))}>
                <small>H{heading.level}</small><span>{heading.label}</span>
              </button></li>
            {/each}
          </ul>
        {:else}<p role="status">This note has no Markdown headings.</p>{/if}
      {:else}
        {#if inspection.links.length}
          <ul>
            {#each inspection.links as link (link.position)}
              {@const id = resolve(link.target, noteId, link.relative)}
              {@const destination = `${link.target}${link.heading ? `#${link.heading}` : ''}`}
              <li>
                {#if id}
                  <button class="row" type="button" onclick={() => close(() => follow(id, link.heading))}>
                    <span>{link.label}</span>{#if destination !== link.label}<small>{destination}</small>{/if}
                  </button>
                {:else}
                  <div class="row unresolved"><span>{link.label}</span><small>Unresolved: {destination}</small></div>
                {/if}
              </li>
            {/each}
          </ul>
        {:else}<p role="status">This note has no local links or embeds.</p>{/if}
      {/if}
    {/if}
  </div>
</dialog>

<style>
  dialog {
    box-sizing: border-box;
    width: min(36rem, calc(100vw - 2rem));
    max-height: min(36rem, calc(100vh - 2rem));
    padding: 0;
    color: var(--ink, CanvasText);
    background: var(--raised, Canvas);
    border: 1px solid var(--line, GrayText);
    border-radius: 12px;
    box-shadow: 0 16px 48px #0005;
  }
  dialog[open] { display: flex; flex-direction: column; }
  dialog::backdrop { background: #0007; }
  header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 14px 16px 10px; }
  h2 { font-size: 1.05rem; margin: 0; }
  .title { min-width: 0; }
  p { color: var(--muted, GrayText); margin: 0; font-size: .85rem; overflow-wrap: anywhere; }
  .sections { display: flex; flex-wrap: wrap; gap: 4px; padding: 0 16px 10px; border-bottom: 1px solid var(--line, GrayText); }
  button { font: inherit; color: inherit; background: transparent; border: 0; cursor: pointer; border-radius: 6px; }
  .close { display: grid; place-items: center; padding: 5px; }
  .sections button { padding: 4px 8px; }
  .sections button[aria-pressed='true'] { background: var(--teal-wash, Highlight); color: var(--teal, HighlightText); }
  button:hover { background: var(--teal-wash, #8882); }
  button:focus-visible { outline: 2px solid var(--teal, Highlight); outline-offset: -2px; }
  .results { min-height: 0; overflow: auto; padding: 10px 16px 14px; }
  .results p + p { margin-top: 6px; }
  ul { list-style: none; padding: 0; margin: 4px 0 0; }
  .row { display: flex; flex-direction: column; width: 100%; gap: 2px; padding: 5px 8px; text-align: start; overflow-wrap: anywhere; }
  .row.outline { flex-direction: row; align-items: baseline; gap: 7px; padding-inline-start: calc(8px + var(--depth) * 12px); }
  .outline small { flex: none; }
  .row small, .unresolved { color: var(--muted, GrayText); }
</style>
