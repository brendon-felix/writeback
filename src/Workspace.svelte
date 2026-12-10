<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { ArrowDownToLine, ArrowUpRight, BookOpen, Braces, ChevronDown, ChevronRight, Circle, FileText, Inbox, Link2, PanelLeft, Plus, Search, X } from 'lucide-svelte';
  import { EditorView } from '@codemirror/view';
  import type { ViewUpdate } from '@codemirror/view';
  import type { EditorState } from '@codemirror/state';
  import { desktop } from './native';
  import type { NoteSummary } from './native';
  import { gotoHeading, newEditorState, previewMode, vimMode } from './editor';
  import { insertAtSelection, livePreview } from './preview';
  import { vim } from '@replit/codemirror-vim';
  import { Prec } from '@codemirror/state';

  type Position = { anchor: number; head: number; scroll: number };
  type Session = { state: EditorState; text: string; revision: string; saved: string; timer?: ReturnType<typeof setTimeout>; pending?: Promise<boolean>; error?: string };
  type Layout = { active: string; tabs: string[]; positions: Record<string, Position>; live: boolean; modal: boolean };
  const defaults: Layout = { active: 'welcome', tabs: ['welcome', 'course', 'project'], positions: {}, live: true, modal: true };
  const key = 'writeback.layout.1';
  const readLayout = () => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? '{}') } as Layout; }
    catch { return defaults; }
  };
  const initial = readLayout();
  const groups = ['Workspace', 'Capture'] as const;
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const captureMod = mod === '⌘' ? '⌘ ⇧ Space' : 'Ctrl Shift Space';
  const sessions = new Map<string, Session>();
  const positions = initial.positions;
  let editorHost: HTMLDivElement;
  let pickerInput = $state<HTMLInputElement>();
  let pickerDialog = $state<HTMLDialogElement>();
  let editor: EditorView | undefined;
  let openOrdinal = 0;
  let summaries = $state<NoteSummary[]>([]);
  let tabs = $state([...initial.tabs]);
  let active = $state('');
  let live = $state(initial.live);
  let modal = $state(initial.modal);
  let rail = $state(true);
  let expanded = $state({ Workspace: true, Capture: true });
  let picker = $state<'' | 'open' | 'link'>('');
  let query = $state('');
  let choice = $state(0);
  let latest = $state<NoteSummary | undefined>();
  let hasShortcut = $state(false);
  let status = $state('Opening workspace…');
  let message = $state('');
  let error = $state('');
  let cursorLine = $state(1);
  let restoreRaf = 0;
  let positionTimer: ReturnType<typeof setTimeout> | undefined;

  const card = (id: string) => summaries.find(note => note.id === id);
  const results = $derived(summaries.filter(note => (picker !== 'link' || note.id !== active) && `${note.title} ${note.group}`.toLowerCase().includes(query.trim().toLowerCase())));

  function persistLayout() {
    try { localStorage.setItem(key, JSON.stringify({ active, tabs, positions, live, modal })); }
    catch { /* Layout is optional; it never holds note text. */ }
  }

  function rememberPosition() {
    if (!editor || !active) return;
    const { anchor, head } = editor.state.selection.main;
    positions[active] = { anchor, head, scroll: editor.scrollDOM.scrollTop };
    cursorLine = editor.state.doc.lineAt(head).number;
    clearTimeout(positionTimer);
    positionTimer = setTimeout(persistLayout, 110);
  }

  function replaceSummary(note: NoteSummary) {
    if (summaries.some(s => s.id === note.id)) summaries = summaries.map(n => n.id === note.id ? note : n);
    else summaries = [...summaries.slice(0, 4), note, ...summaries.slice(4)];
  }

  function scheduleSave(id: string, session: Session) {
    clearTimeout(session.timer);
    if (id === active) status = 'Unsaved changes';
    session.timer = setTimeout(() => { void flush(id); }, 430);
  }

  async function flush(id: string): Promise<boolean> {
    const session = sessions.get(id);
    if (!session) return true;
    clearTimeout(session.timer);
    if (session.pending) {
      if (!await session.pending) return false;
      return flush(id);
    }
    if (session.text === session.saved) return true;
    const text = session.text;
    if (id === active) status = 'Saving…';
    session.pending = desktop.save(id, text, session.revision).then(note => {
      session.saved = text;
      session.revision = note.revision;
      session.error = undefined;
      replaceSummary(note.summary);
      if (id === active) { status = text === session.text ? 'Saved locally' : 'Unsaved changes'; error = ''; }
      return true;
    }).catch(e => {
      session.error = String(e);
      if (id === active) { error = session.error; status = 'Not saved'; }
      return false;
    }).finally(() => { session.pending = undefined; });
    const saved = await session.pending;
    if (saved && session.text !== session.saved) scheduleSave(id, session);
    return saved;
  }

  function editorUpdate(id: string, update: ViewUpdate) {
    const session = sessions.get(id);
    if (!session) return;
    session.state = update.state;
    if (update.docChanged) {
      session.text = update.state.sliceDoc();
      scheduleSave(id, session);
    }
    if (id === active && (update.docChanged || update.selectionSet)) rememberPosition();
  }

  async function openNote(id: string, heading?: string, focus = true) {
    if (!id) return;
    const ordinal = ++openOrdinal;
    try {
      let session = sessions.get(id);
      if (!session) {
        const note = await desktop.read(id);
        if (ordinal !== openOrdinal) return;
        const state = newEditorState(note.text, positions[id] ?? { anchor: 0, head: 0 }, live, modal, {
          onUpdate: update => editorUpdate(id, update),
          follow: (target, section) => { void openNote(target, section); },
        });
        session = { state, text: note.text, saved: note.text, revision: note.revision };
        sessions.set(id, session);
        replaceSummary(note.summary);
      }
      if (ordinal !== openOrdinal) return;
      if (active && active !== id) { rememberPosition(); void flush(active); }
      const switching = active !== id || !editor;
      const scroll = positions[id]?.scroll ?? 0;
      active = id;
      if (!tabs.includes(id)) tabs = [...tabs, id];
      error = session.error ?? '';
      status = session.error ? 'Not saved' : session.text === session.saved ? 'Saved locally' : 'Unsaved changes';
      if (!editor) {
        editor = new EditorView({ state: session.state, parent: editorHost });
        editor.scrollDOM.addEventListener('scroll', rememberPosition, { passive: true });
      } else if (switching) editor.setState(session.state);
      const view = editor;
      const effects = [];
      if ((previewMode.get(view.state) === livePreview) !== live) effects.push(previewMode.reconfigure(live ? livePreview : []));
      if ((!Array.isArray(vimMode.get(view.state))) !== modal) effects.push(vimMode.reconfigure(modal ? Prec.high(vim()) : []));
      if (effects.length) view.dispatch({ effects });
      cancelAnimationFrame(restoreRaf);
      const hasHeading = heading ? gotoHeading(view, heading) : false;
      if (heading && !hasHeading) message = `Heading not found: ${heading}`;
      if (switching && !hasHeading) {
        view.scrollDOM.scrollTop = scroll;
        restoreRaf = requestAnimationFrame(() => {
          if (active === id) { view.scrollDOM.scrollTop = scroll; rememberPosition(); }
        });
      }
      cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      if (focus) view.focus();
      persistLayout();
    } catch (e) { if (ordinal === openOrdinal) error = String(e); }
  }

  async function closeTab(id: string) {
    if (!await flush(id)) return;
    if (tabs.length === 1 && active === id) {
      if (id !== 'welcome') await openNote('welcome');
      else return;
    } else if (active === id) {
      const index = tabs.indexOf(id);
      await openNote(tabs[index + 1] ?? tabs[index - 1]);
      if (active === id) return;
    }
    tabs = tabs.filter(tab => tab !== id);
    persistLayout();
  }

  function switchLive(value: boolean) {
    live = value;
    editor?.dispatch({ effects: previewMode.reconfigure(live ? livePreview : []) });
    persistLayout();
    editor?.focus();
  }

  function toggleVim() {
    modal = !modal;
    editor?.dispatch({ effects: vimMode.reconfigure(modal ? Prec.high(vim()) : []) });
    persistLayout();
    editor?.focus();
  }

  function openCapture() { void desktop.openCapture().catch(e => { error = String(e); }); }

  async function showPicker(kind: 'open' | 'link') {
    if (kind === 'link' && !editor) return;
    picker = kind;
    query = '';
    choice = 0;
    await tick();
    if (pickerDialog && !pickerDialog.open) pickerDialog.showModal();
    pickerInput?.focus();
  }

  function dismissPicker() {
    pickerDialog?.close();
    picker = '';
    editor?.focus();
  }

  function choose(note: NoteSummary | undefined) {
    if (!note) return;
    const kind = picker;
    dismissPicker();
    if (kind === 'link' && editor) {
      const label = note.title.replace(/[\[\]|\r\n]/g, '').trim();
      insertAtSelection(editor, `[[${note.id}|${label || 'Capture'}]]`);
    } else void openNote(note.id);
  }

  function pickerKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      choice = Math.max(0, Math.min(results.length - 1, choice + (event.key === 'ArrowDown' ? 1 : -1)));
      document.getElementById(`choice-${choice}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') { event.preventDefault(); choose(results[choice]); }
    else if (event.key === 'Escape') { event.preventDefault(); dismissPicker(); }
  }

  function bridgeKeys(event: KeyboardEvent) {
    if (event.isComposing || !(mod === '⌘' ? event.metaKey : event.ctrlKey) || event.altKey) return;
    const code = event.key.toLowerCase();
    if (!['p', 'k', 's'].includes(code) && !(event.shiftKey && event.code === 'Space')) return;
    event.preventDefault();
    event.stopPropagation();
    if (code === 'p') void showPicker('open');
    else if (code === 'k') void showPicker('link');
    else if (code === 's') { if (active) void flush(active); }
    else if (!hasShortcut) openCapture();
  }

  function railKeys(event: KeyboardEvent) {
    if (event.isComposing || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches('[data-nav]')) return;
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.rail [data-nav]')];
    const index = buttons.indexOf(event.target);
    if (index === -1) return;
    event.preventDefault();
    const offset = event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1;
    buttons[Math.max(0, Math.min(buttons.length - 1, index + offset))]?.focus();
  }

  onMount(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;
    window.addEventListener('keydown', bridgeKeys, true);
    window.addEventListener('pagehide', persistLayout);
    void (async () => {
      try {
        const unsub = await desktop.onCapture(note => { replaceSummary(note); latest = note; expanded.Capture = true; });
        if (!mounted) { unsub(); return; }
        unlisten = unsub;
        const [notes, shortcut] = await Promise.all([desktop.list(), desktop.hasShortcut()]);
        if (!mounted) return;
        summaries = notes;
        hasShortcut = shortcut;
        tabs = tabs.filter(id => notes.some(n => n.id === id));
        await openNote(notes.some(n => n.id === initial.active) ? initial.active : 'welcome', undefined, false);
      } catch (e) { if (mounted) error = String(e); }
    })();
    return () => {
      mounted = false;
      unlisten?.();
      window.removeEventListener('keydown', bridgeKeys, true);
      window.removeEventListener('pagehide', persistLayout);
      clearTimeout(positionTimer);
      cancelAnimationFrame(restoreRaf);
      editor?.destroy();
    };
  });
</script>

<div class="workspace" class:rail-collapsed={!rail}>
  <header class="window-bar" data-tauri-drag-region>
    <div class="identity"><span class="logo-mark"><ArrowDownToLine size={15} strokeWidth={2.5} /></span><strong>Writeback</strong><span class="preview-label">Preview</span></div>
    <div class="top-actions">
      <button class="icon-button" title="Toggle sidebar" aria-label="Toggle sidebar" aria-pressed={rail} onclick={() => rail = !rail}><PanelLeft size={17} /></button>
      <button class="pill" onclick={() => showPicker('open')}><Search size={15} /><span>Quick open</span><kbd>{mod} P</kbd></button>
      <button class="pill add-capture" onclick={openCapture}><Plus size={16} /><span>Quick Capture</span>{#if hasShortcut}<kbd>{captureMod}</kbd>{/if}</button>
    </div>
  </header>

  {#if rail}
    <aside class="rail" aria-label="Notes sidebar">
      <div class="rail-inner">
        <div class="rail-heading">Open notes</div>
        <nav aria-label="Vertical note tabs" class="vertical-tabs">
          {#each tabs as id (id)}
            <div class="tab-row" class:active={active === id}>
              <button class="tab-main" aria-current={active === id ? 'page' : undefined} data-nav onkeydown={railKeys} onclick={() => openNote(id)}><FileText size={15} /><span>{card(id)?.title ?? id}</span></button>
              <button class="tab-close" title="Close tab" aria-label={`Close ${card(id)?.title ?? id}`} onclick={() => closeTab(id)}><X size={13} /></button>
            </div>
          {/each}
        </nav>
        <div class="rail-rule"></div>
        {#each groups as group (group)}
          <div class="file-section">
            <button class="section-heading" data-nav onkeydown={railKeys} aria-expanded={expanded[group]} onclick={() => expanded[group] = !expanded[group]}>
              {#if expanded[group]}<ChevronDown size={13} />{:else}<ChevronRight size={13} />{/if}
              {#if group === 'Capture'}<Inbox size={14} />{:else}<BookOpen size={14} />{/if}
              <span>{group}</span>
            </button>
            {#if expanded[group]}
              {#each summaries.filter(note => note.group === group) as note (note.id)}
                <button class="file-row" class:current={active === note.id} data-nav onkeydown={railKeys} title={note.title} onclick={() => openNote(note.id)}><FileText size={14} /><span>{note.title}</span></button>
              {:else}
                {#if group === 'Capture'}<p class="empty-rail">Untitled thoughts land here.</p>{/if}
              {/each}
            {/if}
          </div>
        {/each}
      </div>
      <footer class="rail-foot"><Circle size={8} fill="currentColor" /> Local workspace</footer>
    </aside>
  {/if}

  <main class="note-pane" aria-label="Note workspace">
    <header class="note-bar">
      <div class="breadcrumbs"><span>{card(active)?.group ?? 'Workspace'}</span><ChevronRight size={13} /><strong>{card(active)?.title ?? 'Writeback'}</strong></div>
      <button class="icon-button compose-link" title="Insert wikilink" aria-label="Insert wikilink" onclick={() => showPicker('link')}><Link2 size={17} /></button>
      <div class="mode-switch" aria-label="Markdown display">
        <button class:chosen={live} aria-pressed={live} onclick={() => switchLive(true)}>Live Preview</button>
        <button class:chosen={!live} aria-pressed={!live} onclick={() => switchLive(false)}><Braces size={13} /> Source</button>
      </div>
    </header>
    {#if error}<div class="status-banner error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onclick={() => error = ''}><X size={14} /></button></div>{/if}
    {#if message}<div class="status-banner" role="status"><span>{message}</span><button aria-label="Dismiss message" onclick={() => message = ''}><X size={14} /></button></div>{/if}
    <div class="editor-host" bind:this={editorHost}></div>
    <footer class="note-footer"><span class="status" aria-live="polite">{status}</span><span class="line-status">Ln {cursorLine}</span><button class="quiet" aria-pressed={modal} onclick={toggleVim}>Vim {modal ? 'on' : 'off'}</button></footer>
  </main>

  {#if latest}
    <div class="toast glass" role="status"><span class="toast-icon"><ArrowDownToLine size={15} /></span><div><strong>Capture saved</strong><p>{latest.title}</p></div><button class="icon-button" title="Open capture" aria-label="Open saved capture" onclick={() => { const id = latest?.id; latest = undefined; if (id) void openNote(id); }}><ArrowUpRight size={16} /></button><button class="icon-button" aria-label="Dismiss capture notification" onclick={() => latest = undefined}><X size={15} /></button></div>
  {/if}
</div>

{#if picker}
  <dialog class="picker glass" bind:this={pickerDialog} aria-label={picker === 'link' ? 'Insert wikilink' : 'Quick open'} oncancel={(event) => { event.preventDefault(); dismissPicker(); }}>
      <div class="picker-input"><Search size={18} /><input aria-label="Find a note" bind:this={pickerInput} bind:value={query} placeholder={picker === 'link' ? 'Find a note to link…' : 'Find a note…'} oninput={() => choice = 0} onkeydown={pickerKey} aria-controls="picker-items" /><button class="icon-button" aria-label="Close picker" onclick={dismissPicker}><X size={16} /></button></div>
      <div class="picker-items" id="picker-items">
        {#each results as note, i (note.id)}
          <button id={`choice-${i}`} class:current={i === choice} onclick={() => choose(note)} onfocus={() => choice = i} onkeydown={pickerKey}><FileText size={15} /><span>{note.title}</span><small>{note.group}</small></button>
        {:else}<p>No matching notes.</p>{/each}
      </div>
  </dialog>
{/if}
