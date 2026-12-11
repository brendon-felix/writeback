<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { flip } from 'svelte/animate';
  import { slide } from 'svelte/transition';
  import { cubicOut } from 'svelte/easing';
  import { reorderTabs } from './tab-order';
  import type { DropSide } from './tab-order';
  import { BookOpen, Braces, ChevronRight, Circle, FileText, Hash, Inbox, Link2, PanelLeftClose, PanelLeftOpen, Plus, Search, X } from 'lucide-svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import WindowControls from './WindowControls.svelte';
  import { EditorView } from '@codemirror/view';
  import { foldedRanges, unfoldEffect } from '@codemirror/language';
  import { findNext, findPrevious, openSearchPanel } from '@codemirror/search';
  import type { ViewUpdate } from '@codemirror/view';
  import type { EditorState } from '@codemirror/state';
  import { desktop } from './native';
  import type { Note, NoteHit, NoteSummary } from './native';
  import { FolderOpen } from 'lucide-svelte';
  import FilePicker from './FilePicker.svelte';
  import NoteSearch from './NoteSearch.svelte';
  import NewTab from './NewTab.svelte';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { workspaceShortcut } from './shortcuts';
  import type { WorkspaceShortcut } from './shortcuts';
  import EditorWidthHandle from './EditorWidthHandle.svelte';
  import { defaultEditorWidth, readEditorWidth } from './editor-width';
  import { gotoHeading, lineNumberMode, newEditorState, numberedGutter, previewMode, sourceDisplay, vimEditing, vimMode } from './editor';
  import { insertAtSelection, livePreview } from './preview';
  import { CodeMirror, getCM, Vim } from '@replit/codemirror-vim';
  import { bindVimPrompt } from './vim-prompt';
  import { scrollEditorHeader } from './smooth-scroll';

  type Position = { anchor: number; head: number; scroll: number };
  type NoteMenu = { id: string; heading?: string; x: number; y: number; returnTo?: HTMLElement };
  type Session = { state: EditorState; text: string; revision: string; saved: string; timer?: ReturnType<typeof setTimeout>; pending?: Promise<boolean>; error?: string };
  type Layout = { active: string; tabs: string[]; recent: string[]; positions: Record<string, Position>; live: boolean; modal: boolean; lineNumbers: boolean; rail: boolean; railWidth: number; editorWidth: number };
  const defaultRailWidth = 242;
  const defaults: Layout = { active: 'welcome', tabs: ['welcome', 'course', 'project'], recent: [], positions: {}, live: true, modal: true, lineNumbers: false, rail: true, railWidth: defaultRailWidth, editorWidth: defaultEditorWidth };
  const key = 'writeback.layout.1';
  const readLayout = () => {
    try { return { ...defaults, ...JSON.parse(localStorage.getItem(key) ?? '{}') } as Layout; }
    catch { return defaults; }
  };
  const initial = readLayout();
  const groups = ['Workspace', 'Capture', 'Files'] as const;
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const isWindows = /Windows/i.test(navigator.userAgent);
  const nativeWindow = getCurrentWindow();
  const clampRail = (width: number) => Number.isFinite(width) ? Math.min(310, Math.max(190, width)) : defaultRailWidth;
  const sessions = new Map<string, Session>();
  const closingTabs = new Set<string>();
  const discarding = new Set<string>();
  // Note IDs are non-empty. An empty ID in the tab list is a real New Tab;
  // an empty list shows the same launcher without leaving a tab open.
  const newTab = '';
  const positions = initial.positions;
  let editorHost: HTMLDivElement;
  let editorFrame = $state<HTMLDivElement>();
  let editorWidth = $state(readEditorWidth(initial.editorWidth));
  let editorPaneWidth = $state(0);
  let pickerInput = $state<HTMLInputElement>();
  let pickerDialog = $state<HTMLDialogElement>();
  let noteMenu = $state<NoteMenu>();
  let noteMenuDialog = $state<HTMLDialogElement>();
  let editor: EditorView | undefined;
  let openOrdinal = 0;
  let summaries = $state<NoteSummary[]>([]);
  let tabs = $state([...initial.tabs]);
  let tabDrag = $state<{ id: string; floating: boolean }>();
  let tabDrop = $state<{ id: string; side: DropSide }>();
  let tabAnnouncement = $state('');
  let active = $state(newTab);
  let recent = $state(initial.recent);
  let loaded = $state(false);
  let launcher = $state<HTMLDivElement>();
  let live = $state(initial.live);
  let modal = $state(initial.modal);
  let lineNumbers = $state(initial.lineNumbers === true);
  let rail = $state(initial.rail);
  let railWidth = $state(clampRail(initial.railWidth));
  let drawer = $state(false);
  let resizing = $state(false);
  let drawerTimer: ReturnType<typeof setTimeout> | undefined;
  let expanded = $state({ Workspace: true, Capture: true, Files: true });
  let filesVisible = $state(false);
  let focusMode = $state(false);
  const railDocked = $derived(rail && !focusMode);
  let searchInitial = $state<string>();
  let settings = $state<HTMLDialogElement>();
  let settingsOpen = $state(false);
  let browsing = false;
  let readyForFiles = false;
  let picker = $state<'' | 'open' | 'link'>('');
  let query = $state('');
  let choice = $state(0);
  let creatingNote = $state(false);
  let quitting = $state(false);
  let status = $state('Opening workspace…');
  let message = $state('');
  let error = $state('');
  let cursorLine = $state(1);
  let editorMode = $state('Normal');
  let unbindVimMode: (() => void) | undefined;
  let restoreRaf = 0;
  let positionTimer: ReturnType<typeof setTimeout> | undefined;

  const card = (id: string) => summaries.find(note => note.id === id);
  const recentNotes = $derived(recent.map(card).filter((note): note is NoteSummary => !!note).slice(0, 6));
  const results = $derived(summaries.filter(note => (picker !== 'link' || (note.id !== active && note.group !== 'Files')) && `${note.title} ${note.group}`.toLowerCase().includes(query.trim().toLowerCase())));

  function wikiText(id: string, heading?: string) {
    const label = (card(id)?.title ?? id).replace(/[\[\]|\r\n]/g, '').trim();
    return `[[${id}${heading ? `#${heading}` : ''}|${label || 'Note'}]]`;
  }

  function persistLayout() {
    try { localStorage.setItem(key, JSON.stringify({ active, tabs, recent, positions, live, modal, lineNumbers, rail, railWidth, editorWidth })); }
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
    if (discarding.has(id)) return true;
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

  async function quitAfterSaving(discard = false) {
    if (quitting) return;
    quitting = true;
    // Stop input before taking the final save snapshot. A failed save leaves
    // the working buffer available rather than discarding it on quit.
    await tick();
    rememberPosition();
    persistLayout();
    try {
      const ids = [...sessions.keys()];
      if (discard) {
        // Do not start new writes; let writes already handed to the OS finish.
        for (const [id, session] of sessions) {
          discarding.add(id);
          clearTimeout(session.timer);
        }
        await Promise.all([...sessions.values()].map(session => session.pending));
      }
      const saved = discard ? [] : await Promise.all(ids.map(flush));
      const failed = ids[saved.indexOf(false)];
      if (failed) {
        quitting = false;
        await tick();
        await openNote(failed);
        error = `Writeback stayed open because this note could not be saved. ${error}`;
      } else await desktop.finishWorkspaceExit();
    } catch (e) { error = `Could not quit Writeback: ${e}`; }
    finally {
      if (discard) discarding.clear();
      quitting = false;
    }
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

  async function openNote(id: string, heading?: string, focus = true, options?: { hit?: NoteHit; reload?: boolean; created?: Note }) {
    if (!id) return;
    const ordinal = ++openOrdinal;
    try {
      let session = sessions.get(id);
      if (!session || options?.reload) {
        const previousText = session?.text;
        const note = options?.created ?? await desktop.read(id);
        if (ordinal !== openOrdinal) return;
        if (options?.reload && session) {
          if (session.text !== previousText || session.text !== session.saved) return;
          if (note.revision === session.revision) { replaceSummary(note.summary); return; }
        }
        const state = newEditorState(note.text, positions[id] ?? { anchor: 0, head: 0 }, live, modal, {
          onUpdate: update => editorUpdate(id, update),
          follow: (target, section) => { void openNote(target, section); },
          linkMenu: (event, target, section) => { void showNoteMenu(event, target, section); },
        });
        session = { state, text: note.text, saved: note.text, revision: note.revision };
        sessions.set(id, session);
        replaceSummary(note.summary);
      }
      if (ordinal !== openOrdinal) return;
      if (active && active !== id) { rememberPosition(); void flush(active); }
      const switching = active !== id || !editor || options?.reload;
      const scroll = positions[id]?.scroll ?? 0;
      if (!tabs.includes(id)) {
        tabs = !options?.created && active === newTab && tabs.includes(newTab) ? tabs.map(tab => tab === newTab ? id : tab) : [...tabs, id];
      }
      active = id;
      recent = [id, ...recent.filter(note => note !== id)].slice(0, 24);
      error = session.error ?? '';
      status = session.error ? 'Not saved' : session.text === session.saved ? 'Saved locally' : 'Unsaved changes';
      if (!editor) {
        editor = new EditorView({ state: session.state, parent: editorHost });
        editor.scrollDOM.addEventListener('scroll', rememberPosition, { passive: true });
      } else if (switching) editor.setState(session.state);
      const view = editor;
      const effects = [];
      if ((previewMode.get(view.state) === livePreview) !== live) effects.push(previewMode.reconfigure(live ? livePreview : sourceDisplay));
      if ((vimMode.get(view.state) === vimEditing) !== modal) effects.push(vimMode.reconfigure(modal ? vimEditing : []));
      if ((lineNumberMode.get(view.state) === numberedGutter) !== lineNumbers) effects.push(lineNumberMode.reconfigure(lineNumbers ? numberedGutter : []));
      if (effects.length) view.dispatch({ effects });
      if (switching || effects.length) bindVimMode();
      cancelAnimationFrame(restoreRaf);
      const hasHeading = heading ? gotoHeading(view, heading) : false;
      if (heading && !hasHeading) message = `Heading not found: ${heading}`;
      if (options?.hit) {
        const line = view.state.doc.line(Math.min(view.state.doc.lines, options.hit.line));
        const anchor = Math.min(line.to, line.from + options.hit.column);
        const folds: ReturnType<typeof unfoldEffect.of>[] = [];
        foldedRanges(view.state).between(anchor, anchor, (from, to) => { if (anchor > from && anchor <= to) folds.push(unfoldEffect.of({ from, to })); });
        view.dispatch({ selection: { anchor }, effects: [...folds, EditorView.scrollIntoView(anchor, { y: 'center' })] });
      } else if (switching && !hasHeading) {
        view.scrollDOM.scrollTop = scroll;
        restoreRaf = requestAnimationFrame(() => {
          if (active === id) { view.scrollDOM.scrollTop = scroll; rememberPosition(); }
        });
      }
      cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      persistLayout();
      if (focus) {
        await tick();
        if (ordinal === openOrdinal && active === id) {
          view.focus();
          const cm = options?.created && modal ? getCM(view) : null;
          if (cm && !cm.state.vim?.insertMode) Vim.handleKey(cm, 'i', 'user');
        }
      }
    } catch (e) { if (ordinal === openOrdinal) error = String(e); }
  }

  function leaveEditor() {
    ++openOrdinal;
    rememberPosition();
    cancelAnimationFrame(restoreRaf);
    unbindVimMode?.();
    unbindVimMode = undefined;
    editor?.destroy();
    editor = undefined;
    active = newTab;
    status = '';
    error = '';
    message = '';
  }

  function focusLauncher() {
    void tick().then(() => { if (!active) launcher?.focus(); });
  }

  function showNewTab(create = false) {
    if (!loaded || quitting) return;
    const previous = active;
    leaveEditor();
    if (previous) void flush(previous);
    if (create && !tabs.includes(newTab)) tabs = [...tabs, newTab];
    persistLayout();
    focusLauncher();
  }

  function activateTab(id: string) {
    if (id === newTab) showNewTab();
    else void openNote(id);
  }

  async function closeTab(id: string, discard = false) {
    if (quitting || closingTabs.has(id) || !tabs.includes(id)) return;
    closingTabs.add(id);
    try {
      const session = sessions.get(id);
      if (discard && session) {
        discarding.add(id);
        clearTimeout(session.timer);
        await session.pending;
        clearTimeout(session.timer);
      } else if (session) {
        do {
          if (!await flush(id)) {
            error = `Could not close ${card(id)?.title ?? 'the tab'}: ${session.error ?? 'save failed'}`;
            return;
          }
        } while (session.text !== session.saved && !discarding.has(id));
      }
      const index = tabs.indexOf(id);
      const next = tabs[index + 1] ?? tabs[index - 1];
      const wasActive = active === id || (!active && !tabs.includes(newTab));
      if (wasActive) leaveEditor();
      if (discard) sessions.delete(id);
      tabs = tabs.filter(tab => tab !== id);
      persistLayout();
      if (wasActive) {
        if (next !== undefined) activateTab(next);
        else focusLauncher();
      }
    } finally {
      closingTabs.delete(id);
      if (discard && !quitting) discarding.delete(id);
    }
  }

  function closeTabOrWindow() {
    if (!loaded) return;
    if (tabs.length) void closeTab(tabs.includes(active) ? active : tabs[0]);
    else void nativeWindow.close().catch(e => { error = String(e); });
  }

  function switchLive(value: boolean) {
    live = value;
    editor?.dispatch({ effects: previewMode.reconfigure(live ? livePreview : sourceDisplay) });
    persistLayout();
    editor?.focus();
  }

  function toggleLineNumbers() {
    lineNumbers = !lineNumbers;
    editor?.dispatch({ effects: lineNumberMode.reconfigure(lineNumbers ? numberedGutter : []) });
    persistLayout();
  }

  function bindVimMode() {
    unbindVimMode?.();
    const cm = editor && getCM(editor);
    const sync = () => {
      const mode = cm?.state.vim?.mode;
      editorMode = mode ? mode[0].toUpperCase() + mode.slice(1) : 'Normal';
    };
    sync();
    if (cm) {
      const unbindPrompt = bindVimPrompt(cm, [
        { id: 'quick-open', label: 'Quick Open', run: () => { void showPicker('open'); } },
        { id: 'search-all', label: 'Search All Notes', run: showSearch },
        { id: 'find', label: 'Find in Current Note', run: () => runShortcut('find') },
        { id: 'settings', label: 'Settings', run: () => { void showSettings(); } },
        { id: 'focus-mode', label: 'Toggle Focus Mode', run: toggleFocusMode },
        { id: 'open-file', label: 'Open File', run: showFiles },
        { id: 'browse-files', label: 'Browse Files', run: () => { void browseDirect(); } },
        { id: 'new-note', label: 'New Note', run: createNote },
        { id: 'insert-wikilink', label: 'Insert Wikilink', run: () => { void showPicker('link'); } },
        { id: 'live-preview', label: 'Live Preview', run: () => switchLive(true) },
        { id: 'source', label: 'Source Mode', run: () => switchLive(false) },
        { id: 'line-numbers', label: 'Toggle Line Numbers', run: toggleLineNumbers },
        { id: 'sidebar', label: 'Toggle Sidebar', run: toggleRail },
        { id: 'new-tab', label: 'New Tab', run: () => showNewTab(true) },
        { id: 'close-tab', label: 'Close Tab', run: closeTabOrWindow },
      ], () => { if (active) void flush(active); }, (all, discard) => {
        if (all) void quitAfterSaving(discard);
        else if (active) void closeTab(active, discard);
      });
      CodeMirror.on(cm, 'vim-mode-change', sync);
      unbindVimMode = () => {
        unbindPrompt();
        CodeMirror.off(cm, 'vim-mode-change', sync);
      };
    } else unbindVimMode = undefined;
  }

  function toggleVim() {
    modal = !modal;
    editor?.dispatch({ effects: vimMode.reconfigure(modal ? vimEditing : []) });
    bindVimMode();
    persistLayout();
    editor?.focus();
  }

  async function createNote() {
    if (!loaded || quitting || creatingNote) return;
    creatingNote = true;
    try {
      const note = await desktop.createNote();
      replaceSummary(note.summary);
      if (!quitting) {
        expanded.Workspace = true;
        await openNote(note.summary.id, undefined, true, { created: note });
      }
    } catch (e) { error = `Could not create a note: ${e}`; }
    finally { creatingNote = false; }
  }

  async function recoverLegacyDraft() {
    // Capture used localStorage for its unfinished draft; keep it only until
    // its original bytes are safely written to a regular note.
    const draftKey = 'writeback.capture.draft.1';
    let draft: string | null;
    try { draft = localStorage.getItem(draftKey); } catch { return; }
    if (!draft?.trim()) return;
    try {
      const note = await desktop.createNote(draft);
      replaceSummary(note.summary);
      localStorage.removeItem(draftKey);
    } catch (e) { error = `Could not recover the old capture draft: ${e}`; }
  }

  function toggleFocusMode() {
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    drawer = false;
    focusMode = !focusMode;
  }

  function toggleRail() {
    if (focusMode) {
      focusMode = false;
      if (rail) return;
    }
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    rail = !rail;
    drawer = false;
    persistLayout();
  }

  function trackPointer(event: PointerEvent) {
    if (resizing) { railWidth = clampRail(event.clientX); return; }
    if (rail || focusMode || picker || filesVisible || noteMenu || tabDrag || event.pointerType !== 'mouse') return;
    if (!drawer && event.clientX <= 16 && event.clientY >= 54) {
      if (!drawerTimer) drawerTimer = setTimeout(() => { drawer = true; drawerTimer = undefined; }, 145);
    } else if (drawer && event.clientX > railWidth + 24) {
      if (!drawerTimer) drawerTimer = setTimeout(() => { drawer = false; drawerTimer = undefined; }, 195);
    } else {
      clearTimeout(drawerTimer);
      drawerTimer = undefined;
    }
  }

  function endResize() {
    if (resizing) { resizing = false; persistLayout(); }
  }

  function resizeKeys(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    railWidth = clampRail(railWidth + (event.key === 'ArrowLeft' ? -12 : 12));
    persistLayout();
  }

  function dragHeader(event: MouseEvent) {
    if (event.button !== 0 || !(event.target instanceof Element) || event.target.closest('button,input')) return;
    event.preventDefault();
    if (event.detail === 2) void nativeWindow.toggleMaximize().catch(() => {});
    else void nativeWindow.startDragging().catch(() => {});
  }

  function scrollUnderHeader(event: WheelEvent) {
    if (editor) scrollEditorHeader(editor, event);
  }

  async function showNoteMenu(event: MouseEvent | KeyboardEvent, id: string, heading?: string) {
    event.preventDefault();
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    const trigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : undefined;
    const keyboard = event instanceof KeyboardEvent || (!event.clientX && !event.clientY);
    const rect = trigger?.getBoundingClientRect();
    noteMenu = { id, heading, x: keyboard ? rect?.left ?? 16 : event.clientX,
      y: keyboard ? rect?.bottom ?? 16 : event.clientY, returnTo: trigger };
    await tick();
    const dialog = noteMenuDialog;
    if (!dialog || !noteMenu) return;
    if (!dialog.open) dialog.showModal();
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left = `${Math.max(8, Math.min(noteMenu.x, innerWidth - bounds.width - 8))}px`;
    dialog.style.top = `${Math.max(8, Math.min(noteMenu.y, innerHeight - bounds.height - 8))}px`;
    dialog.querySelector('button')?.focus();
  }

  function dismissNoteMenu() {
    const target = noteMenu?.returnTo;
    noteMenuDialog?.close();
    noteMenu = undefined;
    if (target?.isConnected) target.focus();
    else editor?.focus();
  }

  function noteMenuKeys(event: KeyboardEvent) {
    const items = [...(noteMenuDialog?.querySelectorAll('button') ?? [])];
    if (!items.length || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
      : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items[next]?.focus();
  }

  async function copyNoteLink(id: string, heading?: string) {
    try { await navigator.clipboard.writeText(wikiText(id, heading)); }
    catch { error = 'Could not copy the wikilink.'; }
  }

  function showFiles() {
    if (filesVisible || browsing) return;
    if (picker) dismissPicker();
    filesVisible = true;
  }

  function closeFiles() {
    filesVisible = false;
    editor?.focus();
  }

  async function acceptFile(note: Note) {
    replaceSummary(note.summary);
    expanded.Files = true;
    await openNote(note.summary.id);
  }

  async function browseDirect() {
    if (browsing || quitting) return;
    browsing = true;
    if (filesVisible) closeFiles();
    if (picker) dismissPicker();
    try {
      const note = await desktop.browseFile(false, active || null);
      if (note) await acceptFile(note);
    } catch (e) { error = String(e); }
    finally { browsing = false; }
  }

  async function receiveFiles() {
    if (!readyForFiles || quitting) return;
    try {
      const opened = await desktop.pendingFiles();
      if (opened.notes.length) {
        if (filesVisible) closeFiles();
        if (picker) dismissPicker();
        for (const note of opened.notes) await acceptFile(note);
      }
      if (opened.errors.length) error = opened.errors.join('; ');
    } catch (e) { error = String(e); }
  }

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
      insertAtSelection(editor, wikiText(note.id));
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

  function dismissSearch() {
    searchInitial = undefined;
    void tick().then(() => editor?.focus());
  }

  function showSearch() {
    if (searchInitial !== undefined) {
      document.querySelector<HTMLInputElement>('.note-search input')?.focus();
      return;
    }
    if (browsing) return;
    if (noteMenu) dismissNoteMenu();
    if (picker) dismissPicker();
    if (filesVisible) closeFiles();
    if (settingsOpen) dismissSettings();
    const range = editor?.state.selection.main;
    const selected = range && !range.empty ? editor?.state.sliceDoc(range.from, Math.min(range.to, range.from + 240)) ?? '' : '';
    searchInitial = !selected.includes('\n') ? selected.slice(0, 240) : '';
  }

  function chooseSearchHit(hit: NoteHit) {
    searchInitial = undefined;
    void tick().then(() => openNote(hit.id, undefined, true, { hit }));
  }

  function searchDrafts() {
    return Object.fromEntries([...sessions].filter(([, session]) => session.text !== session.saved).map(([id, session]) => [id, session.text]));
  }

  async function showSettings() {
    if (settingsOpen) { dismissSettings(); return; }
    if (browsing) return;
    if (noteMenu) dismissNoteMenu();
    if (picker) dismissPicker();
    if (filesVisible) closeFiles();
    searchInitial = undefined;
    settingsOpen = true;
    await tick();
    if (settingsOpen && !settings?.open) settings?.showModal();
  }

  function dismissSettings() {
    settings?.close();
    settingsOpen = false;
    editor?.focus();
  }

  async function refreshCurrent() {
    const id = active;
    if (!id) return;
    rememberPosition();
    if (await flush(id) && active === id) await openNote(id, undefined, true, { reload: true });
  }

  function runShortcut(command: WorkspaceShortcut): boolean {
    if (quitting) return false;
    switch (command) {
      case 'quit': void quitAfterSaving(); return true;
      case 'close-tab':
        if (browsing) return true;
        const taskStatus = editor?.dom.querySelector<HTMLDialogElement>('.wb-task-status[open]');
        if (taskStatus) taskStatus.close();
        else if (settingsOpen) dismissSettings();
        else if (noteMenu) dismissNoteMenu();
        else if (searchInitial !== undefined) dismissSearch();
        else if (filesVisible) closeFiles();
        else if (picker) dismissPicker();
        else closeTabOrWindow();
        return true;
      case 'minimize': void nativeWindow.minimize().catch(() => {}); return true;
      case 'fullscreen': void nativeWindow.isFullscreen().then(value => nativeWindow.setFullscreen(!value)).catch(() => {}); return true;
      case 'settings': void showSettings(); return true;
      case 'search-all': showSearch(); return true;
    }
    if (noteMenu || settingsOpen || searchInitial !== undefined || browsing) return false;
    if (filesVisible && command !== 'open-file' && command !== 'browse-file') return false;
    switch (command) {
      case 'new-tab': if (!picker) showNewTab(true); return true;
      case 'next-tab': case 'previous-tab': {
        if (picker || tabs.length < 2) return false;
        const index = tabs.indexOf(active);
        const next = index < 0 ? 0 : (index + (command === 'next-tab' ? 1 : -1) + tabs.length) % tabs.length;
        activateTab(tabs[next]);
        return true;
      }
      case 'find': case 'find-next': case 'find-previous': {
        if (!editor || picker) return false;
        if (command === 'find' && !editor.dom.contains(document.activeElement)) editor.focus();
        (command === 'find' ? openSearchPanel : command === 'find-next' ? findNext : findPrevious)(editor);
        return true;
      }
      case 'open-file': showFiles(); break;
      case 'browse-file': void browseDirect(); break;
      case 'quick-open': void showPicker('open'); break;
      case 'link': void showPicker('link'); break;
      case 'save': if (active) void flush(active); break;
      case 'refresh': if (!picker) void refreshCurrent(); break;
      case 'sidebar': toggleRail(); break;
      case 'focus-mode': toggleFocusMode(); break;
      case 'new-note': if (!picker) void createNote(); break;
    }
    return true;
  }

  function bridgeKeys(event: KeyboardEvent) {
    const command = workspaceShortcut(event, mod === '⌘');
    if (event.repeat && (command === 'close-tab' || command === 'new-tab' || command === 'new-note')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const help = event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
      && !(event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input,textarea,select')))
      && !picker && !filesVisible && !noteMenu && searchInitial === undefined;
    if (!(command ? runShortcut(command) : help && runShortcut('settings'))) return;
    event.preventDefault();
    event.stopPropagation();
  }

  function tabMotion(node: Element) {
    const duration = node.ownerDocument.defaultView?.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 175;
    return { duration, easing: cubicOut };
  }
  const tabSlide = (node: Element) => slide(node, tabMotion(node));
  const tabFlip = (node: Element, rects: { from: DOMRect; to: DOMRect }) => flip(node, rects, tabMotion(node));

  function moveTab(id: string, target: string, side: DropSide) {
    const next = reorderTabs(tabs, id, target, side);
    if (next === tabs) return;
    tabs = next;
    persistLayout();
    tabAnnouncement = `${card(id)?.title ?? 'New tab'} moved to position ${tabs.indexOf(id) + 1} of ${tabs.length}.`;
  }

  function startTabDrag(event: DragEvent, id: string, floating: boolean) {
    if (!event.dataTransfer) return;
    event.dataTransfer.effectAllowed = 'move';
    // WebKit requires a payload. Do not expose the note's ID or contents.
    event.dataTransfer.setData('application/x-writeback-tab', 'tab');
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    tabDrag = { id, floating };
    tabDrop = undefined;
  }

  function finishTabDrag() {
    tabDrag = undefined;
    tabDrop = undefined;
  }

  function tabDropTarget(event: DragEvent, floating: boolean) {
    if (tabDrag?.floating !== floating || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('[data-tab-id]');
    const nav = event.currentTarget as HTMLElement;
    const rows = [...nav.querySelectorAll<HTMLElement>('[data-tab-id]:not([inert])')];
    const target = row && rows.includes(row) ? row : rows.find(item => event.clientY <= item.getBoundingClientRect().bottom) ?? rows.at(-1);
    if (!target) return;
    const { top, height } = target.getBoundingClientRect();
    return { id: target.dataset.tabId!, side: (event.clientY < top + height / 2 ? 'before' : 'after') as DropSide };
  }

  function tabDragOver(event: DragEvent, floating: boolean) {
    const target = tabDropTarget(event, floating);
    if (!target || !tabDrag) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    tabDrop = reorderTabs(tabs, tabDrag.id, target.id, target.side) === tabs ? undefined : target;
  }

  function tabDropOn(event: DragEvent, floating: boolean) {
    const target = tabDropTarget(event, floating);
    if (!target || !tabDrag) return;
    event.preventDefault();
    moveTab(tabDrag.id, target.id, target.side);
    finishTabDrag();
  }

  function tabKeys(event: KeyboardEvent, id: string) {
    if (!event.isComposing && event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && ['ArrowUp', 'ArrowDown'].includes(event.key)) {
      event.preventDefault();
      const up = event.key === 'ArrowUp';
      const target = tabs[tabs.indexOf(id) + (up ? -1 : 1)];
      if (target !== undefined) {
        const button = event.currentTarget as HTMLButtonElement;
        moveTab(id, target, up ? 'before' : 'after');
        // A keyed DOM move can blur the moved button in some WebViews.
        void tick().then(() => { if (button.isConnected) button.focus({ preventScroll: true }); });
      }
      return;
    }
    railKeys(event, id);
  }

  function railKeys(event: KeyboardEvent, id?: string) {
    if (!event.isComposing && id && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      void showNoteMenu(event, id);
      return;
    }
    if (event.isComposing || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches('[data-nav]')) return;
    const panel = event.target.closest('.rail');
    const buttons = [...(panel?.querySelectorAll<HTMLButtonElement>('[data-nav]') ?? [])].filter(item => !item.closest('[inert]'));
    const index = buttons.indexOf(event.target);
    if (index === -1) return;
    event.preventDefault();
    const offset = event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1;
    buttons[Math.max(0, Math.min(buttons.length - 1, index + offset))]?.focus();
  }

  onMount(() => {
    let mounted = true;
    const listeners: (() => void)[] = [];
    window.addEventListener('keydown', bridgeKeys, true);
    window.addEventListener('pagehide', persistLayout);
    void (async () => {
      try {
        const exitUnsub = await desktop.onExitRequested(() => { void quitAfterSaving(); });
        if (!mounted) { exitUnsub(); return; }
        listeners.push(exitUnsub);
        for (const register of [() => desktop.onFilesOpened(receiveFiles), () => desktop.onBrowseRequested(browseDirect), () => desktop.onShortcut(runShortcut)]) {
          const stop = await register();
          if (!mounted) { stop(); return; }
          listeners.push(stop);
        }
        await desktop.workspaceReady();
        const notes = await desktop.list();
        if (!mounted) return;
        summaries = notes;
        tabs = tabs.filter(id => id === newTab || notes.some(n => n.id === id));
        loaded = true;
        const restored = tabs.includes(initial.active) ? initial.active : tabs[0];
        if (restored) await openNote(restored, undefined, false);
        if (!mounted) return;
        readyForFiles = true;
        await receiveFiles();
        if (mounted) await recoverLegacyDraft();
      } catch (e) { if (mounted) error = String(e); }
    })();
    return () => {
      mounted = false;
      readyForFiles = false;
      listeners.forEach(unlisten => unlisten());
      window.removeEventListener('keydown', bridgeKeys, true);
      window.removeEventListener('pagehide', persistLayout);
      clearTimeout(positionTimer);
      clearTimeout(drawerTimer);
      cancelAnimationFrame(restoreRaf);
      unbindVimMode?.();
      editor?.destroy();
    };
  });
</script>

{#snippet sidebar(floating: boolean)}
      <div class="rail-titlebar" data-tauri-drag-region></div>
      <div class="rail-actions">
        <button class="new-note" title={`New note (${mod} N)`} disabled={creatingNote} onclick={createNote}><Plus size={15} />New note</button>
        <button class="icon-button" aria-label="Quick open" title={`Quick open (${mod} P)`} onclick={() => showPicker('open')}><Search size={15} /></button>
      </div>
      <button class="open-file-action" title={`Open File (${mod} O)`} onclick={showFiles}><FolderOpen size={15} /> Open File…</button>
      <button class="open-file-action" title={`Search All Notes (${mod} Shift F)`} onclick={showSearch}><Search size={15} /> Search All Notes…</button>
      <div class="rail-inner">
        <div class="rail-tabs-heading"><div class="rail-heading">Tabs</div><button class="icon-button" aria-label="New tab" title={`New tab (${mod} T)`} onclick={() => showNewTab(true)}><Plus size={14} /></button></div>
        <nav aria-label="Vertical note tabs" class="vertical-tabs" ondragover={(event) => tabDragOver(event, floating)}
          ondragleave={(event) => { if (tabDrag?.floating === floating && !event.currentTarget.contains(event.relatedTarget as Node | null)) tabDrop = undefined; }}
          ondrop={(event) => tabDropOn(event, floating)}>
          {#each tabs as id (id)}
            <div class="tab-slot" data-tab-id={id} animate:tabFlip transition:tabSlide>
              <div class="tab-row" class:active={active === id} class:dragging={tabDrag?.id === id && tabDrag.floating === floating}
                class:drop-before={tabDrag?.floating === floating && tabDrop?.id === id && tabDrop.side === 'before'}
                class:drop-after={tabDrag?.floating === floating && tabDrop?.id === id && tabDrop.side === 'after'}>
                <button class="tab-main" draggable="true" ondragstart={(event) => startTabDrag(event, id, floating)} ondragend={finishTabDrag}
                  aria-keyshortcuts="Alt+Shift+ArrowUp Alt+Shift+ArrowDown" aria-current={active === id ? 'page' : undefined} data-nav onkeydown={(event) => tabKeys(event, id)} oncontextmenu={(event) => { if (id) void showNoteMenu(event, id); }} onclick={() => activateTab(id)}><FileText size={15} /><span>{id ? card(id)?.title ?? id : 'New tab'}</span></button>
                <button class="tab-close" title="Close tab" aria-label={`Close ${id ? card(id)?.title ?? id : 'new tab'}`} onclick={() => closeTab(id)}><X size={13} /></button>
              </div>
            </div>
          {/each}
        </nav>
        <div class="rail-rule"></div>
        {#each groups.filter(group => group === 'Workspace' || summaries.some(note => note.group === group)) as group (group)}
          <div class="file-section">
            <button class="section-heading" data-nav onkeydown={(event) => railKeys(event)} aria-expanded={expanded[group]}
              aria-controls={`rail-${floating ? 'drawer' : 'dock'}-${group}`} onclick={() => expanded[group] = !expanded[group]}>
              <ChevronRight class="section-chevron" size={13} />
              {#if group === 'Capture'}<Inbox size={14} />{:else}<BookOpen size={14} />{/if}
              <span>{group}</span>
            </button>
            <div id={`rail-${floating ? 'drawer' : 'dock'}-${group}`} class="rail-accordion" class:open={expanded[group]} inert={!expanded[group]} aria-hidden={!expanded[group]}>
              <div class="rail-accordion-body">
                {#each summaries.filter(note => note.group === group) as note (note.id)}
                  <button class="file-row" class:current={active === note.id} data-nav onkeydown={(event) => railKeys(event, note.id)} oncontextmenu={(event) => showNoteMenu(event, note.id)} title={note.path ?? note.title} onclick={() => openNote(note.id)}><FileText size={14} /><span>{note.title}</span></button>
                {/each}
              </div>
            </div>
          </div>
        {/each}
      </div>
      {#if !floating}<footer class="rail-foot"><Circle size={8} fill="currentColor" /> On this device</footer>{/if}
{/snippet}

<svelte:window onpointermove={trackPointer} onpointerup={endResize} onpointercancel={endResize} onblur={endResize} />

<div class="workspace" class:rail-collapsed={!railDocked} class:focus-mode={focusMode} class:resizing inert={quitting} style:--rail-width={`${railWidth}px`}>
  {#if isWindows}<WindowControls />{/if}
  <aside class="rail-dock" id="notes-sidebar" aria-label="Notes sidebar" inert={!railDocked} aria-hidden={!railDocked}>
    <div class="rail dock-panel">{@render sidebar(false)}</div>
  </aside>
  <aside class="rail drawer frosted" class:visible={!railDocked && drawer && !focusMode} aria-label="Notes drawer" inert={railDocked || !drawer || focusMode} aria-hidden={railDocked || !drawer || focusMode}>
    {@render sidebar(true)}
  </aside>
  {#if !railDocked && !drawer && !focusMode}<div class="rail-edge" aria-hidden="true"></div>{/if}
  <button class="icon-button sidebar-toggle" class:glass={!railDocked} aria-controls="notes-sidebar" aria-expanded={railDocked}
    title={`${railDocked ? 'Hide' : 'Show'} sidebar (${mod} B)`} aria-label={railDocked ? 'Hide sidebar' : 'Show sidebar'} onclick={toggleRail}>
    {#if railDocked}<PanelLeftClose size={17} />{:else}<PanelLeftOpen size={17} />{/if}
  </button>
  {#if railDocked}
    <!-- svelte-ignore a11y_no_noninteractive_element_interactions, a11y_no_noninteractive_tabindex (a focusable adjustable separator is the accessible splitter pattern) -->
    <div class="rail-grip" role="separator" tabindex="0" aria-label="Resize sidebar" aria-orientation="vertical" aria-valuemin="190" aria-valuemax="310" aria-valuenow={railWidth}
      onpointerdown={(event) => { if (event.button === 0) { event.preventDefault(); resizing = true; } }}
      ondblclick={() => { railWidth = defaultRailWidth; persistLayout(); }} onkeydown={resizeKeys}><span></span></div>
  {/if}

  <span class="sr-only" role="status">{tabAnnouncement}</span>
  <main class="note-pane" aria-label="Note workspace" style:--wb-editor-width={`${editorWidth}px`}>
    <div class="top-edge" aria-hidden="true"></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <header class="window-bar" onmousedown={dragHeader} onwheel={scrollUnderHeader}>
      <div class="breadcrumbs"><span>{card(active)?.group ?? 'Workspace'}</span><ChevronRight size={13} /><strong title={card(active)?.path}>{card(active)?.title ?? (loaded ? 'New tab' : 'Writeback')}</strong></div>
      {#if !focusMode}
        <div class="header-tools" role="group" aria-label="Workspace tools">
          <button class="icon-button glass" title={`Search All Notes (${mod} Shift F)`} aria-label="Search all notes" onclick={showSearch}><Search size={16} /></button>
          <button class="icon-button glass" title={`New note (${mod} N)`} aria-label="New note" disabled={creatingNote} onclick={createNote}><Plus size={17} /></button>
        </div>
      {/if}
    </header>
    {#if error}<div class="status-banner error" role="alert"><span>{error}</span><button aria-label="Dismiss error" onclick={() => error = ''}><X size={14} /></button></div>{/if}
    {#if message}<div class="status-banner" role="status"><span>{message}</span><button aria-label="Dismiss message" onclick={() => message = ''}><X size={14} /></button></div>{/if}
    <div class="editor-frame" hidden={!active} bind:this={editorFrame}>
      <div id="note-editor" class="editor-host" bind:this={editorHost} bind:clientWidth={editorPaneWidth}></div>
      {#if active && editorPaneWidth && editorFrame}
        <EditorWidthHandle bind:width={editorWidth} available={editorPaneWidth} frame={editorFrame} oncommit={persistLayout} />
      {/if}
    </div>
    {#if !active && loaded}
      <div class="launcher-frame" tabindex="-1" bind:this={launcher}>
        <NewTab notes={recentNotes} {mod} onOpenNote={openNote} onQuickOpen={() => showPicker('open')} onOpenFile={showFiles} onSearch={showSearch} onNewNote={createNote} />
      </div>
    {/if}
    {#if active}<div class="note-actions glass" role="group" aria-label="Note tools">
      <div class="mode-switch" role="group" aria-label="Markdown display">
        <button class:chosen={live} aria-pressed={live} onclick={() => switchLive(true)}><BookOpen size={14} />Live Preview</button>
        <button class:chosen={!live} aria-pressed={!live} onclick={() => switchLive(false)}><Braces size={14} />Source</button>
      </div>
      <span class="tool-divider" aria-hidden="true"></span>
      <button class="icon-button" title={`Insert wikilink (${mod} K)`} aria-label="Insert wikilink" onclick={() => showPicker('link')}><Link2 size={16} /></button>
      <button class="icon-button" title="Line numbers" aria-label="Line numbers" aria-pressed={lineNumbers} onclick={toggleLineNumbers}><Hash size={15} /></button>
      <span class="tool-divider" aria-hidden="true"></span>
      <button class="editor-mode" data-mode={modal ? editorMode : 'Off'} aria-label={`Vim ${modal ? 'on' : 'off'}`} aria-pressed={modal}
        title={modal ? `Vim · ${editorMode} — click to disable` : 'Enable Vim'} onclick={toggleVim}>{modal ? editorMode : 'Vim off'}</button>
    </div>
    <div class="sr-only" role="status">{status}</div><span class="sr-only">Ln {cursorLine}</span>{/if}
  </main>

</div>

{#if searchInitial !== undefined}
  <NoteSearch initial={searchInitial} drafts={searchDrafts} choose={chooseSearchHit} dismiss={dismissSearch} />
{/if}

{#if settingsOpen}
  <dialog class="picker workspace-settings glass" bind:this={settings} use:dismissBackdrop={dismissSettings} aria-label="Writeback settings"
    oncancel={(event) => { event.preventDefault(); dismissSettings(); }}>
    <header><h2>Settings</h2><button class="icon-button" aria-label="Close settings" onclick={dismissSettings}><X size={15} /></button></header>
    <div class="workspace-settings-body">
      <label><input type="checkbox" checked={live} onchange={() => switchLive(!live)} /> Live Preview</label>
      <label><input type="checkbox" checked={modal} onchange={toggleVim} /> Vim editing</label>
      <label><input type="checkbox" checked={lineNumbers} onchange={toggleLineNumbers} /> Line numbers</label>
      <label><input type="checkbox" checked={focusMode} onchange={toggleFocusMode} /> Focus mode</label>
      <button class="settings-reset" onclick={() => { editorWidth = defaultEditorWidth; persistLayout(); }}>Reset editor width</button>
      <h3>Keyboard shortcuts</h3>
      <dl>
        <dt>Search all notes</dt><dd><kbd>{mod} Shift F</kbd></dd>
        <dt>Find in note</dt><dd><kbd>{mod} F</kbd></dd>
        <dt>Find next / previous</dt><dd><kbd>{mod} G</kbd> / <kbd>{mod} Shift G</kbd></dd>
        <dt>New note</dt><dd><kbd>{mod} N</kbd></dd>
        <dt>New tab / Close tab</dt><dd><kbd>{mod} T</kbd> / <kbd>{mod} W</kbd></dd>
        <dt>Cycle tabs</dt><dd><kbd>Ctrl Tab</kbd> / <kbd>Ctrl Shift Tab</kbd></dd>
        <dt>Quick Open / Open File</dt><dd><kbd>{mod} P</kbd> / <kbd>{mod} O</kbd></dd>
        <dt>Focus mode / Sidebar</dt><dd><kbd>{mod} {mod === '⌘' ? '⌥' : 'Alt'} F</kbd> / <kbd>{mod} B</kbd></dd>
        <dt>Refresh note</dt><dd><kbd>{mod} R</kbd></dd>
        <dt>Full screen</dt><dd><kbd>{mod === '⌘' ? '⌃ ⌘ F' : 'F11'}</kbd></dd>
        {#if mod === '⌘'}<dt>Minimize / Hide</dt><dd><kbd>⌘ M</kbd> / <kbd>⌘ H</kbd></dd>{/if}
        <dt>Close window (no tabs) / Quit</dt><dd><kbd>{mod} W</kbd> / <kbd>{mod} Q</kbd></dd>
      </dl>
    </div>
  </dialog>
{/if}

{#if noteMenu}
  {@const { id, heading } = noteMenu}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (modal menu owns backdrop dismissal and keys) -->
  <dialog class="note-menu frosted" bind:this={noteMenuDialog} use:dismissBackdrop={dismissNoteMenu} aria-label="Note actions"
    oncancel={(event) => { event.preventDefault(); dismissNoteMenu(); }}
    onkeydown={noteMenuKeys}>
    <button onclick={() => { dismissNoteMenu(); void openNote(id, heading); }}>Open note</button>
    {#if card(id)?.group !== 'Files'}<button onclick={() => { void copyNoteLink(id, heading); dismissNoteMenu(); }}>Copy wikilink</button>{/if}
    {#if tabs.includes(id)}<button onclick={() => { dismissNoteMenu(); void closeTab(id); }}>Close tab</button>{/if}
  </dialog>
{/if}

{#if filesVisible}
  <FilePicker relativeTo={active || null} onClose={closeFiles} onOpen={(note) => { closeFiles(); void acceptFile(note); }} />
{/if}

{#if picker}
  <dialog class="picker legible" bind:this={pickerDialog} use:dismissBackdrop={dismissPicker} aria-label={picker === 'link' ? 'Insert wikilink' : 'Quick open'} oncancel={(event) => { event.preventDefault(); dismissPicker(); }}>
      <div class="picker-input"><Search size={18} /><input aria-label="Find a note" bind:this={pickerInput} bind:value={query} placeholder={picker === 'link' ? 'Find a note to link…' : 'Find a note…'} oninput={() => choice = 0} onkeydown={pickerKey} aria-controls="picker-items" /><button class="icon-button" aria-label="Close picker" onclick={dismissPicker}><X size={16} /></button></div>
      <div class="picker-items" id="picker-items">
        {#each results as note, i (note.id)}
          <button id={`choice-${i}`} class:current={i === choice} onclick={() => choose(note)} onfocus={() => choice = i} onkeydown={pickerKey}><FileText size={15} /><span>{note.title}</span><small>{note.group}</small></button>
        {:else}<p>No matching notes.</p>{/each}
      </div>
  </dialog>
{/if}
