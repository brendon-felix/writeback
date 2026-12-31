<script lang="ts">
  import { onMount, tick, untrack } from 'svelte';
  import { SvelteMap } from 'svelte/reactivity';
  import { restoreTabActivity, tabsToKeep, type TabActivity } from './tab-lifecycle';
  import { reorderTabs } from './tab-order';
  import type { DropSide } from './tab-order';
  import { ArrowDownUp, BookOpen, Braces, Check, ChevronRight, CornerDownRight, FileText, Grid2X2, Image as ImageIcon, Inbox, Paperclip, PenLine, Layers2, PanelLeftClose, PanelLeftOpen, Pin, Plus, Search, Settings2, X } from 'lucide-svelte';
  import { getCurrentWindow } from '@tauri-apps/api/window';
  import { isTauri } from '@tauri-apps/api/core';
  import WindowControls from './WindowControls.svelte';
  import SyncStatus from './SyncStatus.svelte';
  import AccountSyncStatus, { type AccountSyncSnapshot } from './AccountSyncStatus.svelte';
  import AccountSyncRecovery from './AccountSyncRecovery.svelte';
  import { EditorView } from '@codemirror/view';
  import { isolateHistory } from '@codemirror/commands';
  import { attachmentFilename, attachmentInsertion, attachmentMarkup, containsFiles, fileBlockInsertion, mapAttachmentRange, type InsertRange } from './attachment-input';
  import { hiddenFrontmatter } from './frontmatter';
  import { foldedRanges, unfoldEffect } from '@codemirror/language';
  import { findNext, findPrevious, openSearchPanel } from '@codemirror/search';
  import type { ViewUpdate } from '@codemirror/view';
  import type { EditorState } from '@codemirror/state';
  import { desktop } from './native';
  import type { AliasMention, AttachmentDrop, ContextMenuChoice, ImportedAttachments, Note, NoteHit, NoteSummary, VaultCatalog, KnownVault, WorkspaceInfo } from './native';
  import { ChevronsUpDown, FolderOpen, LayoutTemplate } from 'lucide-svelte';
  import FilePicker from './FilePicker.svelte';
  import NoteSearch from './NoteSearch.svelte';
  import { literalQuery, readSearchSort, type SearchSort } from './search-options';
  import TagBrowser from './TagBrowser.svelte';
  import AttachmentPicker from './AttachmentPicker.svelte';
  import AttachmentNames from './AttachmentNames.svelte';
  import GalleryAttachment from './GalleryAttachment.svelte';
  import TemplateName from './TemplateName.svelte';
  import AttachmentView from './AttachmentView.svelte';
  import DelimitedEditor from './DelimitedEditor.svelte';
  import WorkbookEditor from './WorkbookEditor.svelte';
  import { WorkbookSession } from './workbook-session.svelte';
  import BoardEditor from './BoardEditor.svelte';
  import { boardName, boardSuffix, copyItems, isBlank, isBoard, readBoard, readPreviews, type BoardItem, type Point } from './board';
  import { boardTemplates, freeTemplateName, rebaseLinks, templateExists } from './board-templates';
  import { shownName } from './board-picture';
  import type { BoardEmbeds } from './board-embeds';
  import { changeLinks, embedTarget } from './board-text';
  import { BoardSession, openBoard } from './board-session.svelte';
  import { tableDelimiter } from './delimited-table';
  import { attachmentResolver, attachmentTab, catalogFiles, isWorkbook, reuseFiles, sameLinkTargets } from './attachment-tab';
  import { fileFormat, textFormat, formatLabel, isSourceFile, sourceFilename } from './source-formats';
  import { loadSourceLanguage } from './source-language';
  import { attachmentNameParts, namedAttachment } from './attachment-names';
  import { stopInlineYouTube } from './youtube-player';
  import NewTab from './NewTab.svelte';
  import VaultTree from './VaultTree.svelte';
  import { canMoveVaultItems, createVaultDrag, vaultDragType } from './vault-drag';
  import VaultGallery from './VaultGallery.svelte';
  import { defaultVaultSort, readVaultSort, vaultSortGroups, type VaultSort } from './vault-sort';
  import { gallerySizePreset, type GallerySize } from './gallery-size';
  import NoteNavigator from './NoteNavigator.svelte';
  import type { NavigatorMode } from './note-navigator';
  import { editorPaletteCommands } from './editor-palette-commands';
  import { tablePaletteCommands } from './table-editor';
  import { ancestors, archiveSuccessors, baseName, batchMoveProblem, buildVaultTree, canMove, containsPath, joinPath, noteName, parentPath, relocatedPaths, topLevelTargets, vaultPaths, type VaultEntry, type VaultTarget, type VaultTreeAction } from './vault-tree';
  import { destinationFolder, readFileLocations, storeFileLocations, templateFolder, type FileLocations, type TrashDestination } from './file-locations';
  import { dismissBackdrop } from './dismiss-backdrop';
  import { workspaceShortcut } from './shortcuts';
  import type { WorkspaceShortcut } from './shortcuts';
  import EditorWidthHandle from './EditorWidthHandle.svelte';
  import { defaultEditorWidth, readEditorWidth } from './editor-width';
  import { gotoHeading, lineNumberMode, newEditorState, newSourceState, numberedGutter, previewMode, sourceDisplay, spellcheckMode, spellcheckOff, spellcheckOn, vimEditing, vimMode } from './editor';
  import { insertAtSelection, linkAt, livePreview } from './preview';
  import { keepLinesInPlace } from './mode-scroll';
  import { attachmentPreviews, readFileOnce } from './preview-cache';
  import { notePreviews } from './note-previews';
  import { focusParkedCaret, parkCaret } from './note-caret';
  import { wikiCatalog, wikiContext, wikiResolver } from './wiki-links';
  import { missingLinkDestination } from './missing-link';
  import { refreshEmbeddedNote } from './note-embed';
  import { embeddedQueries, embeddedQuery } from './fenced-embeds';
  import { getCM, Vim } from '@replit/codemirror-vim';
  import { bindVimPrompt } from './vim-prompt';
  import type { AppCommand, VimPalettePrompt } from './command-palette';
  import CommandPalette from './CommandPalette.svelte';
  import HistoryControls from './HistoryControls.svelte';
  import { watchTitlebarUnderlap } from './titlebar-underlap';
  import { emptyViewHistory, historyTarget, remapViewHistory, visitView, type NoteLocation, type ViewHistory, type ViewLocation, type ViewPosition as Position } from './view-history';
  import { insertMarkdownLink } from './markdown-link';
  import { scrollEditorHeader } from './smooth-scroll';
  import { htmlSnippet } from './html-style';
  import { chooseTheme, darkMode, theme, type ThemePreference } from './theme.svelte';
  import Settings, { type SettingsSection } from './Settings.svelte';
  import SyncOnboarding from './SyncOnboarding.svelte';
  import EncryptedSyncSetup from './EncryptedSyncSetup.svelte';
  import { encryptedSyncNative } from './encrypted-sync-native';
  import { syncNative, type SyncAccountStatus } from './sync-native';
  import { SyncOnboardingError } from './sync-onboarding';
  import AiSettingsPanel from './AiSettings.svelte';
  import { aiKeys, aiProviders, completeAi, configureAi, copilot, defaultAiSettings, readAiProfile, readAiSettings, storeAiSettings, testAi, type AiSettings } from './ai-settings';
  import { requestAiCompletion, type AiContext } from './ai-completion';
  import { propertyBlock, readProperties, propertyTypes as supportedPropertyTypes } from './properties';
  import AliasMentions from './AliasMentions.svelte';
  import { aliasChoices, aliasesIn, linkWithAlias } from './aliases';
  import { caretCompletionSource, caretNoteChoices, caretTagChoices } from './caret-completions';
  import type { AliasChoice, AliasMap } from './aliases';
  import type { PropertyInput, PropertyType, PropertyTypes } from './properties';
  import { propertyControls, propertyDisplay, propertyTypes, propertyView, startPropertyDraft, updateProperty } from './property-preview';
  import type { PropertyControls, PropertyDisplay } from './property-preview';

  type MenuAction = { label: string; run: () => void; danger?: boolean; checked?: boolean };
  type NoteMenu = { items: (MenuAction | null)[]; x: number; y: number; returnTo?: HTMLElement };
  type Session = { identity: { id: string }; path?: string; state: EditorState; text: string; revision: string; saved: string; timer?: ReturnType<typeof setTimeout>; pending?: Promise<boolean>; error?: string };
  type RailView = 'tabs' | 'files';
  type PickerKind = 'open' | 'open-new' | 'link' | 'embed' | 'template';
  type ClosedTab = { history: ViewHistory; pinned: boolean };
  const defaultFontSize = 15;
  const clampFontSize = (size: number) => Number.isFinite(size) ? Math.min(28, Math.max(10, Math.round(size))) : defaultFontSize;
  type Layout = { fileTreeSort?: VaultSort; gallerySort?: VaultSort; railView?: RailView; active: string; tabs: string[]; tabActivity?: unknown; activeTab?: string; tabViews?: unknown; recent: string[]; positions: Record<string, Position>; live: boolean; modal: boolean; lineNumbers: boolean; rail: boolean; railWidth: number; editorWidth: number; editorFontSize?: number; spellcheck?: boolean; readableWidth?: boolean; gallerySize?: GallerySize; searchLayout?: 'list' | 'gallery'; searchSort?: SearchSort; searchMatchCase?: boolean };
  const defaultRailWidth = 242;
  const defaults: Layout = { active: 'welcome', tabs: ['welcome', 'course', 'project'], recent: [], positions: {}, live: true, modal: true, lineNumbers: false, rail: true, railWidth: defaultRailWidth, editorWidth: defaultEditorWidth };
  const key = 'writeback.layout.1';
  const readLayout = (storageKey = key) => {
    const base = storageKey === key ? defaults : { ...defaults, active: '', tabs: [] };
    try { return { ...base, ...JSON.parse(localStorage.getItem(storageKey) ?? '{}') } as Layout; }
    catch { return base; }
  };
  const initial = readLayout();
  let layoutKey = `${key}.local-files`;
  let fileLocations = $state(readFileLocations(layoutKey));

  function setFileLocations(locations: FileLocations) {
    fileLocations = locations;
    storeFileLocations(layoutKey, locations);
  }

  function defaultNoteFolder(currentPath?: string) {
    return workspaceInfo.kind === 'folder' ? destinationFolder(fileLocations.notes, currentPath) : undefined;
  }
  let workspaceInfo = $state.raw<WorkspaceInfo>({ kind: 'none' });
  let switchingWorkspace = $state(false);
  const workspaceName = $derived(workspaceInfo.kind === 'folder' ? workspaceInfo.name : workspaceInfo.kind === 'preview' ? 'Workspace' : 'Writeback');
  const groups = ['Workspace', 'Capture', 'Files'] as const;
  const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl';
  const alt = mod === '⌘' ? '⌥' : 'Alt';
  const isWindows = /Windows/i.test(navigator.userAgent);
  const nativeWindow = getCurrentWindow();
  const clampRail = (width: number) => Number.isFinite(width) ? Math.min(310, Math.max(190, width)) : defaultRailWidth;
  const sessions = new Map<string, Session>();
  const fileSessions = new SvelteMap<string, WorkbookSession | BoardSession>();
  const bufferIds = () => [...sessions.keys(), ...fileSessions.keys()];
  const vaultDrag = createVaultDrag();
  const tabDragType = 'application/x-writeback-tab';
  let galleryDragToken: string | undefined;
  let tabVaultDragToken: string | undefined;
  let vaultDropTarget: HTMLElement | undefined;
  const closingTabs = new Set<string>();
  const discarding = new Set<string>();
  // The launcher has no document. Tab keys are independent of document IDs.
  const newTab = '';
  const launcherLocation = { id: newTab };
  let tabSerial = 0;
  let positions = { ...initial.positions };
  let editorHost: HTMLDivElement;
  let editorFrame = $state<HTMLDivElement>();
  let editorAvailable = $state(0);
  let editorWidth = $state(readEditorWidth(initial.editorWidth));
  let editorFontSize = $state(clampFontSize(initial.editorFontSize ?? defaultFontSize));
  let spellcheck = $state(initial.spellcheck === true);
  let readableWidth = $state(initial.readableWidth !== false);
  let gallerySize = $state<GallerySize>(gallerySizePreset(initial.gallerySize).id);
  let searchLayout = $state<'list' | 'gallery'>(initial.searchLayout === 'gallery' ? 'gallery' : 'list');
  let searchSort = $state<SearchSort>(readSearchSort(initial.searchSort));
  let searchMatchCase = $state(initial.searchMatchCase === true);
  let closedTabs = $state.raw<ClosedTab[]>([]);
  let noteNavigator = $state.raw<{ mode: NavigatorMode; id: string; text: string }>();
  let pickerInput = $state<HTMLInputElement>();
  let pickerDialog = $state<HTMLDialogElement>();
  let noteMenu = $state.raw<NoteMenu>();
  let nativeMenuOpen = $state(false);
  let menuRequest = 0;
  let pendingMenu: { request: number; menu: NoteMenu; workspace: WorkspaceInfo } | undefined;
  let noteMenuDialog = $state<HTMLDialogElement>();
  let editor: EditorView | undefined;
  let openOrdinal = $state(0);
  let openingNote = $state.raw<{ tab: string; ordinal: number }>();
  // Always replaced, never mutated. Deep proxies are slow for large vaults.
  let summaries = $state.raw<NoteSummary[]>([]);
  let vaultFolders = $state.raw<string[]>([]);
  let galleryFrame = $state<HTMLDivElement>();
  let galleryCards = $state<{ clearSelection(): boolean }>();
  let galleryCrumb = $state<HTMLElement>();
  let vaultExpanded = $state.raw(new Set<string>());
  let expandedTimer: ReturnType<typeof setTimeout> | undefined;
  let vaultChanging = $state(false);
  let vaultAction = $state<VaultTreeAction>();
  let vaultDialog = $state<HTMLDialogElement>();
  let vaultInput = $state('');
  let vaultDestination = $state('');
  let vaultProblem = $state('');
  let updateRenameLinks = $state(true);
  let vaultTrigger: HTMLElement | undefined;
  let catalogOrdinal = 0;
  let vaultRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  let syncRefreshKey = $state(0);
  let vaultRefreshInFlight = false;
  let nextVaultRefresh = 0;
  let externalOpen: { id: string; at: number } | undefined;
  let watchingVault = false;
  let tabs = $state<string[]>([]);
  const tabActivity = new SvelteMap<string, TabActivity>();
  let tabDrag = $state<{ id: string; floating: boolean }>();
  let tabDrop = $state<{ id: string; side: DropSide }>();
  let tabAnnouncement = $state('');
  let active = $state(newTab);
  let activeTab = $state<string>();
  const tabHistories = new SvelteMap<string, ViewHistory>();
  const viewHistory = $derived(historyFor(activeTab));
  const activeLocation = $derived(tabView(activeTab));
  const galleryVisible = $derived('galleryPath' in activeLocation);
  const searchVisible = $derived('searchQuery' in activeLocation);
  let searchView = $state<{ focus(select?: boolean): void; setQuery(query: string): void; scroll(): number }>();
  const galleryPath = $derived('galleryPath' in activeLocation ? activeLocation.galleryPath : '');
  const backTarget = $derived(historyTarget(viewHistory, -1, true, viewExists));
  const backLocation = $derived(viewHistory.entries[backTarget]);
  const galleryReturn = $derived('id' in activeLocation && activeLocation.openedFrom === 'gallery' && backLocation && 'galleryPath' in backLocation ? backLocation : undefined);
  // Keep the gallery mounted behind the note, including measured cards and image URLs.
  const renderedGalleryPath = $derived(galleryVisible ? galleryPath : galleryReturn?.galleryPath);
  let fileTreeSort = $state<VaultSort>(defaultVaultSort);
  let gallerySort = $state<VaultSort>(defaultVaultSort);
  const galleryTree = $derived(buildVaultTree(vaultFolders, summaries, gallerySort));
  const galleryFolder = $derived((renderedGalleryPath ? [...ancestors(renderedGalleryPath).reverse(), renderedGalleryPath] : [])
    .reduce((node, child) => node.folders.find(folder => folder.path === child) ?? node, galleryTree));
  const galleryCount = $derived(galleryFolder.folders.length + galleryFolder.notes.length);
  const forwardTarget = $derived(historyTarget(viewHistory, 1, true, viewExists));
  let recent = $state(initial.recent);
  let loaded = $state(false);
  let launcher = $state<HTMLDivElement>();
  let live = $state(initial.live);
  let modal = $state(initial.modal);
  let lineNumbers = $state(initial.lineNumbers === true);
  let rail = $state(initial.rail);
  let railView = $state<RailView>('tabs');
  let railWidth = $state(clampRail(initial.railWidth));
  let drawer = $state(false);
  let resizing = $state(false);
  let drawerTimer: ReturnType<typeof setTimeout> | undefined;
  let expanded = $state({ Workspace: true, Capture: true, Files: true });
  let filesVisible = $state(false);
  let focusMode = $state(false);
  const railDocked = $derived(rail && !focusMode);
  let aliasMentionTarget = $state.raw<NoteSummary>();
  let aliasMentionDrafts: Record<string, string> = {};
  let catalogAliases = $state.raw<AliasMap>(new Map());
  let draftAliases = $state.raw<AliasMap>(new Map());
  const knownAliases = $derived(new Map([...catalogAliases, ...draftAliases]));
  let aliasCatalogFor: WorkspaceInfo | undefined;
  let aliasRequest: { workspace: WorkspaceInfo; promise: Promise<void> } | undefined;
  let caretTagRequest: { workspace: WorkspaceInfo; drafts: Record<string, string>; until: number; promise: ReturnType<typeof desktop.tags> } | undefined;
  let tagsOpen = $state(false);
  let attachmentPicker = $state<{ root: string; view: EditorView }>();
  const pendingAttachments = new Map<EditorView, InsertRange>();
  let templateDraft = $state.raw<{ board: BoardSession; items: readonly BoardItem[]; name: string; folder: string; selection?: number }>();
  let attachmentNames = $state.raw<{ names: string[]; resolve: (names: string[] | null) => void }>();
  let settings = $state<HTMLDialogElement>();
  let settingsOpen = $state(false);
  let settingsSection = $state<SettingsSection>('general');
  let syncAccountStatus = $state.raw<SyncAccountStatus>();
  let syncStartupError = $state('');
  let accountReplication = $state(false);
  let encryptedMode = $state(false);
  let encryptedAvailable = $state(false);
  let syncAuthBusy = $state(false);
  let syncAuthError = $state('');

  async function toggleSyncAuth(signOut: boolean) {
    if (syncAuthBusy) return;
    syncAuthBusy = true;
    syncAuthError = '';
    try {
      syncAccountStatus = signOut ? await syncNative.signOut() : await syncNative.signIn(new AbortController().signal);
      if (!signOut && !syncAccountStatus.signedIn) syncAuthError = 'Sign-in did not complete. Try again.';
    } catch {
      syncAuthError = signOut ? 'Sign-out did not complete. Check secure storage.' : 'Sign-in did not complete. Try again.';
      try { syncAccountStatus = await syncNative.status(); } catch { /* Keep the error visible. */ }
    } finally { syncAuthBusy = false; }
  }
  let accountEnrollment = $state('');
  let accountRecoveryRoot = $state('');
  let accountSnapshot = $state.raw<AccountSyncSnapshot>({ phase: 'idle' });
  let accountSyncBusy = false;
  let resolvingSyncConflict = $state(false);
  let accountSyncInterval: ReturnType<typeof setTimeout> | undefined;
  let accountBackoff = 1000;
  const accountRoot = $derived(loaded && workspaceInfo.kind === 'folder' ? workspaceInfo.root : '');

  let knownVaults = $state.raw<KnownVault[]>([]);
  $effect(() => {
    void accountRoot;
    let current = true;
    // Optional: the switcher still offers Open Folder without this list.
    void desktop.knownVaults().then(list => { if (current) knownVaults = list ?? []; }, () => {});
    return () => { current = false; };
  });
  const switchable = $derived(knownVaults.filter(vault => vault.available).map(vault => {
    const twin = knownVaults.some(other => other.root !== vault.root && other.name === vault.name);
    const parent = vault.root.split(/[\\/]/).at(-2);
    return { root: vault.root, label: twin && parent ? `${vault.name} — ${parent}` : vault.name };
  }));

  function showVaultSwitcher(event: MouseEvent) {
    void showContextMenu(event, [
      ...switchable.map(({ root, label }) => ({ label, checked: root === accountRoot, run: () => { if (root !== accountRoot) void openWorkspace(false, undefined, root); } })),
      ...(switchable.length ? [null] : []),
      { label: 'Open Folder as Vault…', run: () => { void openWorkspace(); } },
      { label: 'Synced Vaults…', run: () => { void showSettings('sync'); } },
    ]);
  }

  function queueAccountTick(delay: number) {
    clearTimeout(accountSyncInterval);
    if (accountEnrollment) accountSyncInterval = setTimeout(() => { void runAccountTick(); }, delay);
  }

  async function runAccountTick() {
    const root = accountEnrollment;
    if (!root || root !== accountRoot || accountSnapshot.paused || quitting) return;
    if (accountSyncBusy || resolvingSyncConflict || switchingWorkspace || vaultChanging || protectedSyncPaths().length) { queueAccountTick(1200); return; }
    accountSyncBusy = true;
    accountSnapshot = { ...accountSnapshot, phase: 'syncing', error: null };
    try {
      const report = await syncNative.tick(root);
      if (root !== accountEnrollment) return;
      accountBackoff = 1000;
      if (!accountSnapshot.paused) {
        const at = Date.now();
        accountSnapshot = { ...accountSnapshot, phase: report.more ? 'syncing' : 'synced', working: report.more,
          ...(report.more ? {} : { lastSyncedAt: at }),
          message: report.excludedHiddenEntries ? 'Hidden files and folders are not synced.' : null };
        queueAccountTick(report.more ? 100 : 5000);
      }
    } catch (reason) {
      if (root !== accountEnrollment || accountSnapshot.paused) return;
      accountSnapshot = { ...accountSnapshot, phase: navigator.onLine ? 'attention' : 'offline', working: true, error: reason instanceof Error ? reason.message : String(reason) };
      accountBackoff = Math.min(accountBackoff * 2, 60000);
      queueAccountTick(accountBackoff);
    } finally { accountSyncBusy = false; }
  }

  async function refreshAccountEnrollment(root: string) {
    if (!root) return;
    const encrypted = await encryptedSyncNative.expected();
    const enrolled = encrypted
      ? await encryptedSyncNative.supported() && await encryptedSyncNative.status(root) === 'enrolled'
      : await syncNative.enrolled(root);
    if (root === accountRoot) encryptedMode = encrypted;
    if (root !== accountRoot || !enrolled) return;
    accountEnrollment = root;
    let paused = false;
    try { paused = localStorage.getItem(`writeback.sync.paused:${root}`) === '1'; } catch { /* Optional. */ }
    accountSnapshot = { phase: paused ? 'paused' : 'idle', paused };
    accountBackoff = 1000;
    if (!paused) queueAccountTick(0);
  }

  async function resolveSyncIssue() {
    const root = accountRoot;
    if (!root || root !== accountEnrollment || accountSyncBusy || resolvingSyncConflict || switchingWorkspace || vaultChanging || protectedSyncPaths().length) {
      throw new Error('Save pending edits and wait for vault operations to finish before resolving a conflict.');
    }
    resolvingSyncConflict = true;
    try {
      if (await encryptedSyncNative.resolveNoteConflict(root) && root === accountEnrollment) queueAccountTick(0);
    } finally { resolvingSyncConflict = false; }
  }

  function setAccountPaused(paused: boolean) {
    if (!accountEnrollment) return;
    try { localStorage.setItem(`writeback.sync.paused:${accountEnrollment}`, paused ? '1' : '0'); } catch { /* Optional. */ }
    accountSnapshot = { ...accountSnapshot, paused, phase: paused ? 'paused' : 'idle' };
    clearTimeout(accountSyncInterval);
    if (!paused) queueAccountTick(0);
  }

  $effect(() => {
    const root = accountRoot;
    accountRecoveryRoot = '';
    accountEnrollment = '';
    clearTimeout(accountSyncInterval);
    if (root) void refreshAccountEnrollment(root).catch(() => {
      if (root === accountRoot && accountReplication) error = 'Could not inspect local account-sync state. Check Settings → Sync.';
    });
    return () => clearTimeout(accountSyncInterval);
  });
  $effect(() => {
    if (!settingsOpen || settingsSection !== 'sync') return;
    let current = true;
    syncStartupError = '';
    void Promise.all([syncNative.status(), syncNative.supported(), encryptedSyncNative.expected(), encryptedSyncNative.supported()]).then(([status, supported, e2ee, e2eeSupported]) => {
      if (current) { syncAccountStatus = status; accountReplication = supported; encryptedMode = e2ee; encryptedAvailable = e2eeSupported; }
    }, () => {
      if (current) syncStartupError = 'Could not load Writeback Sync settings. Close Settings and try again.';
    });
    return () => { current = false; };
  });
  function setAppTheme(preference: ThemePreference) {
    void chooseTheme(preference).catch(() => { error = 'Could not change the theme.'; });
  }
  const imageBackgroundBlendingKey = 'writeback.image-background-blending';
  function readImageBackgroundBlending() {
    try { return localStorage.getItem(imageBackgroundBlendingKey) !== 'false'; }
    catch { return true; }
  }
  let imageBackgroundBlending = $state(readImageBackgroundBlending());
  $effect.pre(() => {
    const root = document.documentElement;
    const attribute = 'data-image-background-blending';
    if (imageBackgroundBlending) root.removeAttribute(attribute);
    else root.setAttribute(attribute, 'off');
    return () => root.removeAttribute(attribute);
  });
  function toggleImageBackgroundBlending() {
    imageBackgroundBlending = !imageBackgroundBlending;
    try { localStorage.setItem(imageBackgroundBlendingKey, String(imageBackgroundBlending)); }
    catch { /* Optional; the preference still applies for this session. */ }
  }
  let aiSettings = $state.raw<AiSettings>({ ...defaultAiSettings });
  let aiSessionKey = $state('');
  let aiSavedKey = $state(false);
  let aiCopilotAuthorized = $state(false);
  let aiIssue = $state('');
  let aiKeyChecking = false;
  let aiGeneration = 0;
  $effect(() => { if (settingsOpen && settingsSection === 'ai' && aiSavedKey) void checkAiKey(); });
  let settingsTrigger: HTMLElement | undefined;
  let palette = $state.raw<{ commands: AppCommand[]; vim?: VimPalettePrompt }>();
  let paletteTrigger: HTMLElement | undefined;
  let propertiesMode = $state<PropertyDisplay>('visible');
  let propertySchema = $state.raw<PropertyTypes>({});
  const propertyActions: PropertyControls = {
    save: saveProperty,
    source: () => switchLive(false),
    follow: (view, target, heading, inNewTab) => {
      if (editor === view && active) followLink(target, heading, active, inNewTab);
    },
    openWeb: url => { void desktop.openWeb(url).catch(reason => { error = String(reason); }); },
    searchTag: searchForTag,
  };
  let snippetSource = $state('');
  let snippetDraft = $state('');
  let snippetMessage = $state('');
  $effect(() => {
    const css = htmlSnippet(document, snippetSource);
    const style = document.createElement('style');
    style.textContent = css;
    if (css) document.head.append(style);
    editor?.requestMeasure();
    return () => style.remove();
  });
  let browsing = false;
  let readyForFiles = false;
  let picker = $state<'' | PickerKind>('');
  $effect(() => {
    if (palette || picker || noteMenu || nativeMenuOpen || filesVisible || settingsOpen || tagsOpen || noteNavigator || attachmentPicker || attachmentNames || templateDraft || aliasMentionTarget || vaultAction || switchingWorkspace) stopInlineYouTube();
  });
  let query = $state('');
  let choice = $state(0);
  let creatingNote = $state(false);
  let quitting = $state(false);
  let status = $state('Opening workspace…');
  let message = $state('');
  let error = $state('');
  let closeProblem = $state<{ id: string; text: string }>();
  let cursorLine = $state(1);
  const displayAction = $derived(live ? 'Switch to Source' : 'Switch to Live Preview');
  let removeVimPrompt: (() => void) | undefined;
  let positionTimer: ReturnType<typeof setTimeout> | undefined;

  const filesById = $derived(new Map(summaries.map(note => [note.id, note])));
  const card = (id: string) => filesById.get(id);
  const activeNote = $derived(card(active));
  const activeDelimiter = $derived(tableDelimiter(activeNote?.path));
  let tableSource = $state(false);
  let tableText = $state('');
  let tableGrid = $state<ReturnType<typeof DelimitedEditor>>();
  const showTable = $derived(!!activeDelimiter && !tableSource && !galleryVisible);
  const activeFormat = $derived((activeNote?.attachment ? fileFormat : textFormat)(activeNote?.path));
  const activeSource = $derived(activeFormat !== undefined && activeFormat !== 'markdown');
  const activePath = $derived(vaultPath(activeNote));
  let attachmentViewer = $state<ReturnType<typeof AttachmentView>>();
  let workbookViewer = $state<ReturnType<typeof WorkbookEditor>>();
  const activeSession = $derived(fileSessions.get(active));
  const activeWorkbook = $derived(activeSession instanceof WorkbookSession ? activeSession : undefined);
  const activeWorkbookPath = $derived(!activeNote?.generic && isWorkbook(activePath) ? activePath : activeWorkbook?.path);
  const activeBoard = $derived(activeSession instanceof BoardSession ? activeSession : undefined);
  let boardViewer = $state<ReturnType<typeof BoardEditor>>();
  let boardSerial = 0;
  let attachmentPage = $state<number>();
  // Saving or touching a file shouldn't invalidate the link index just because its timestamp changed.
  let indexedFiles: NoteSummary[] = [];
  const linkFiles = $derived.by(() => {
    if (!sameLinkTargets(indexedFiles, summaries)) indexedFiles = summaries;
    return indexedFiles;
  });
  const resolveAttachment = $derived(attachmentResolver(linkFiles));
  const resolveWiki = $derived(wikiResolver(linkFiles.filter(note => !note.attachment), workspaceInfo.kind === 'folder'));
  const previewLinks = $derived.by(() => {
    const notes = vaultPaths(linkFiles);
    const resolveNotes = resolveWiki;
    const resolveFiles = resolveAttachment;
    return (target: string, source: string) => {
      const path = notes.get(source);
      const file = path && resolveFiles(target, path, true);
      return file ? file.id : resolveNotes(target, source);
    };
  });

  function configureWiki(view: EditorView, source: string, resolve: typeof resolveWiki) {
    if (!previewMode.get(view.state)) return;
    const current = view.state.facet(wikiContext);
    if (current?.resolve !== resolve || current.source !== source) {
      view.dispatch({ effects: wikiCatalog.reconfigure(wikiContext.of({ source, resolve })) });
    }
  }

  $effect(() => {
    const resolve = previewLinks;
    untrack(() => { if (editor && active) configureWiki(editor, active, resolve); });
  });
  const recentNotes = $derived(recent.map(card).filter((note): note is NoteSummary => !!note).slice(0, 6));
  const sidebarLimit = 200;
  const noteInsertionPicker = $derived(picker === 'link' || picker === 'embed');
  const templates = $derived(boardTemplates(summaries, templateFolder(fileLocations)));
  const results = $derived(picker === 'template' ? aliasChoices(templates.filter(note => note.id !== active), new Map(), query, false) : aliasChoices(summaries.filter(note => !noteInsertionPicker || (note.id !== active && note.group !== 'Files' && (picker !== 'embed' || !note.generic))), knownAliases, query, noteInsertionPicker));

  function loadAliasCatalog(force = false) {
    const workspace = workspaceInfo;
    if (aliasRequest?.workspace === workspace) return aliasRequest.promise;
    if (aliasCatalogFor === workspace && !force) return Promise.resolve();
    const request = desktop.aliases().then(entries => {
      if (workspaceInfo !== workspace) return;
      catalogAliases = new Map((entries ?? []).map(entry => [entry.id, entry.aliases]));
      aliasCatalogFor = workspace;
    }).catch(() => { /* Keep filename suggestions if aliases are unavailable. */ }).finally(() => {
      if (aliasRequest?.promise === request) aliasRequest = undefined;
    });
    aliasRequest = { workspace, promise: request };
    return request;
  }

  function wikiText(id: string, heading?: string) {
    const note = card(id);
    const label = (note?.title ?? id).replace(/[\[\]|\r\n]/g, '').trim();
    const path = vaultPath(note);
    if (note?.attachment && path) {
      const fragment = heading ? `#${heading}` : '';
      if (!/[#\[\]|\r\n]/.test(path)) return `[[/${path}${fragment}]]`;
      const encoded = path.split('/').map(part => encodeURIComponent(part).replace(/[()]/g, c => c === '(' ? '%28' : '%29')).join('/');
      return `[${label || 'Attachment'}](/${encoded}${fragment})`;
    }
    const target = path && !/[#\[\]|\r\n]/.test(path) ? path : id;
    return `[[${target}${heading ? `#${heading}` : ''}|${label || 'Note'}]]`;
  }

  function vaultPath(note: NoteSummary | undefined) {
    return workspaceInfo.kind === 'folder' && note?.group === 'Workspace' ? note.path : undefined;
  }

  function navigateNote(id: string, heading?: string, inNewTab = false) {
    void openNote(id, heading, true, { replaceTab: !inNewTab });
  }

  function navigateLinkedNote(id: string, heading?: string, inNewTab = false) {
    void openNote(id, heading, true, { replaceTab: !inNewTab, openedFrom: 'link' });
  }

  function fileLink(target: string, sourceId: string, relative?: boolean) {
    if (workspaceInfo.kind !== 'folder') return resolveWiki(target, sourceId) ?? target;
    const path = vaultPath(card(sourceId));
    const file = path && resolveAttachment(target, path, !relative);
    return file ? file.id : resolveWiki(target, sourceId);
  }

  function followLink(target: string, heading: string | undefined, sourceId: string, inNewTab?: boolean, relative?: boolean) {
    const id = fileLink(target, sourceId, relative);
    if (id) { navigateLinkedNote(id, heading, inNewTab); return; }
    const folder = relative ? undefined : defaultNoteFolder(vaultPath(card(sourceId)));
    if (workspaceInfo.kind === 'folder' && missingLinkDestination(summaries, sourceId, target, folder)) {
      void createLinkedNote(target, heading, sourceId, inNewTab, relative);
    } else message = `No unique vault file found for “${target}”.`;
  }

  async function createLinkedNote(target: string, heading: string | undefined, sourceId: string, inNewTab?: boolean, relative?: boolean) {
    if (!loaded || quitting || creatingNote || vaultChanging || switchingWorkspace) return;
    const workspace = workspaceInfo;
    const ordinal = openOrdinal;
    const stillHere = () => workspaceInfo === workspace && ordinal === openOrdinal && !quitting && !switchingWorkspace;
    creatingNote = true;
    try {
      await refreshCatalog();
      if (!stillHere()) return;
      const existing = fileLink(target, sourceId, relative);
      if (existing) { navigateLinkedNote(existing, heading, inNewTab); return; }
      const folder = relative ? undefined : defaultNoteFolder(vaultPath(card(sourceId)));
      const destination = missingLinkDestination(summaries, sourceId, target, folder);
      if (!destination) { message = `No unique vault file found for “${target}”.`; return; }
      const configured = folder !== undefined && !target.includes('/');
      const note = await desktop.createNote(null, configured ? undefined : destination.folder, destination.name,
        configured ? destination.folder : undefined);
      if (workspaceInfo !== workspace) return;
      replaceSummary(note.summary);
      // A new blank note has no heading or block to jump to yet.
      if (stillHere()) await openNote(note.summary.id, undefined, true, { created: note, replaceTab: !inNewTab });
    } catch (reason) {
      if (!stillHere()) return;
      // An existing file may have appeared after the catalog check. Native
      // creation never overwrites it; open the newly visible target instead.
      await refreshCatalog();
      if (!stillHere()) return;
      const existing = fileLink(target, sourceId, relative);
      if (existing) navigateLinkedNote(existing, heading, inNewTab);
      else error = `Could not create the linked note: ${reason}`;
    } finally { creatingNote = false; }
  }

  function historyFor(tab?: string) { return tab === undefined ? emptyViewHistory : tabHistories.get(tab) ?? emptyViewHistory; }
  function tabView(tab?: string): ViewLocation {
    const history = historyFor(tab);
    return history.entries[history.index] ?? launcherLocation;
  }
  function tabNote(tab: string) {
    const view = tabView(tab);
    return 'id' in view ? view.id : '';
  }
  function tabWithNote(id: string) {
    return id ? tabs.find(tab => tab === activeTab && tabNote(tab) === id) ?? tabs.find(tab => tabNote(tab) === id) : undefined;
  }
  function tabTitle(tab: string) {
    const view = tabView(tab);
    if ('galleryPath' in view) return baseName(view.galleryPath) || 'Gallery';
    if ('searchQuery' in view) return view.searchQuery.trim() || 'Search all notes';
    const workbook = fileSessions.get(view.id);
    return card(view.id)?.title ?? (workbook ? shownName(workbook.path) || boardName : 'New tab');
  }
  function nextTabKey() {
    let key: string;
    do { key = `tab-${++tabSerial}`; } while (tabs.includes(key) || closingTabs.has(key));
    return key;
  }
  function addTab(tab: string) {
    if (!tabs.includes(tab)) tabs = [...tabs, tab];
  }
  function currentPosition(view: EditorView): Position {
    const { anchor, head } = view.state.selection.main;
    return { anchor, head, scroll: view.scrollDOM.scrollTop };
  }
  function captureView(location: ViewLocation): ViewLocation {
    if ('galleryPath' in location && galleryFrame) return { ...location, scroll: galleryFrame.scrollTop };
    if ('searchQuery' in location) return searchView ? { ...location, scroll: searchView.scroll() } : location;
    if ('id' in location && location.id && location.id === active && editor) return { ...location, resume: currentPosition(editor) };
    return location;
  }
  function snapshotTab() {
    const tab = activeTab;
    const history = historyFor(tab);
    const current = history.entries[history.index];
    if (tab === undefined || !current) return;
    const saved = captureView(current);
    if (saved !== current) {
      const entries = history.entries.slice();
      entries[history.index] = saved;
      tabHistories.set(tab, { ...history, entries });
    }
  }
  function viewExists(entry: ViewLocation) {
    if ('searchQuery' in entry) return true;
    return 'galleryPath' in entry
      ? workspaceInfo.kind === 'folder' && (!entry.galleryPath || vaultFolders.includes(entry.galleryPath))
      : !entry.id || fileSessions.has(entry.id) || summaries.some(note => note.id === entry.id && !note.generic);
  }
  function nearestGalleryPath(path: string) {
    while (path && !vaultFolders.includes(path)) path = parentPath(path);
    return path;
  }

  function goInHistory(index: number) {
    if (!loaded || quitting || switchingWorkspace || vaultChanging || index < 0 || !activeTab) return;
    const entry = viewHistory.entries[index];
    if (entry && viewExists(entry)) void activateTab(activeTab, true, index);
  }

  function canReturnToGallery() {
    return !!galleryReturn && loaded && !quitting && !switchingWorkspace && !vaultChanging &&
      !openingNote && !nativeMenuOpen && !document.querySelector('dialog[open]');
  }

  /** Escape for files shown outside the note editor. Like a note, leave the field being edited first. */
  function escapeViewer(event: KeyboardEvent) {
    const { target } = event;
    if (event.key !== 'Escape' || event.repeat || event.isComposing || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || document.fullscreenElement ||
        !(target instanceof Element) || !canReturnToGallery()) return;
    const pane = document.querySelector('.attachment-pane, .spreadsheet-pane, .board-pane');
    if (!pane || target !== document.body && !pane.contains(target)) return;
    event.preventDefault();
    // The board keeps its text input focused, and handles Escape itself while it is in use.
    if (activeBoard || !target.matches('input, textarea, select')) goInHistory(backTarget);
    else if (activeWorkbookPath) workbookViewer?.focus(false);
    else if (showTable) tableGrid?.focus(false);
    else void attachmentViewer?.focus();
  }

  function returnToGallery(view: EditorView) {
    if (editor !== view || !canReturnToGallery()) return false;
    const index = backTarget;
    const ordinal = openOrdinal;
    // Let CodeMirror finish handling the keystroke before Back destroys this view.
    queueMicrotask(() => { if (ordinal === openOrdinal && editor === view) goInHistory(index); });
    return true;
  }

  function sameAiEndpoint(a: AiSettings, b: AiSettings) {
    return a.provider === b.provider && a.endpoint === b.endpoint;
  }

  function aiCredentialScope() {
    return workspaceInfo.kind === 'folder' ? `folder:${workspaceInfo.root}` : workspaceInfo.kind;
  }

  async function resumeAiCopilot(settings = aiSettings) {
    const workspace = layoutKey;
    try {
      const { state } = await copilot.resume();
      if (workspace !== layoutKey || settings !== aiSettings) return;
      setAiCopilotStatus(state === 'authorized');
      if (!aiCopilotAuthorized && state !== 'pending') aiIssue = 'GitHub Copilot needs attention. Open AI settings to connect.';
    } catch (reason) {
      if (workspace === layoutKey && settings === aiSettings) { setAiCopilotStatus(false); aiIssue = String(reason); }
    }
  }

  function setAiCopilotStatus(authorized: boolean) {
    if (authorized !== aiCopilotAuthorized) aiGeneration++;
    aiCopilotAuthorized = authorized;
    if (authorized && aiSettings.provider === 'copilot') aiIssue = '';
  }

  function rememberedAiKey(settings: AiSettings) {
    const profile = readAiProfile(layoutKey, settings.provider);
    return profile.endpoint === settings.endpoint && profile.remembered === true;
  }

  async function checkAiKey(settings = aiSettings) {
    if (settings.provider === 'copilot' || aiKeyChecking) return;
    const workspace = layoutKey;
    const isCurrent = () => layoutKey === workspace && aiSettings === settings;
    aiKeyChecking = true;
    try {
      const saved = await aiKeys.status(aiCredentialScope(), settings);
      if (!isCurrent()) return;
      if (saved && !aiSavedKey) { aiGeneration++; aiSavedKey = true; }
      if (!saved && aiSavedKey && !aiSessionKey) aiIssue = 'The saved AI key is missing. Replace it or forget it in AI Completion settings.';
    } catch (reason) {
      if (isCurrent() && aiSavedKey && !aiSessionKey) aiIssue = String(reason);
    } finally { if (isCurrent()) aiKeyChecking = false; }
  }

  async function applyAiSettings(settings: AiSettings, key: string, storage: 'session' | 'remember' | 'forget') {
    const workspace = layoutKey;
    const scope = aiCredentialScope();
    ++aiGeneration;
    if (storage === 'remember' && key) await aiKeys.save(scope, settings, key);
    if (storage === 'forget' && aiSavedKey) await aiKeys.remove(scope, settings);
    if (storage !== 'forget' && settings.mode !== 'off') await configureAi(scope, settings);
    if (layoutKey !== workspace) return false;
    const sameEndpoint = sameAiEndpoint(aiSettings, settings);
    aiSessionKey = storage === 'forget' || (storage === 'remember' && key) ? '' : key || (sameEndpoint ? aiSessionKey : '');
    aiSavedKey = storage !== 'forget' && ((storage === 'remember' && !!key) || (sameEndpoint ? aiSavedKey : rememberedAiKey(settings)));
    aiKeyChecking = false;
    aiSettings = settings;
    aiIssue = '';
    storeAiSettings(workspace, settings, aiSavedKey);
    if (storage !== 'forget' && settings.mode === 'off') await configureAi(scope, settings);
    if (settings.provider === 'copilot' && settings.mode !== 'off') await resumeAiCopilot(settings);
    else if (!sameEndpoint && !key && storage !== 'forget') await checkAiKey(settings);
    return !!aiSessionKey || aiSavedKey;
  }

  async function testAiSettings(settings: AiSettings, key: string) {
    const same = sameAiEndpoint(aiSettings, settings);
    const configured = aiSettings;
    const result = await testAi(aiCredentialScope(), settings, key || (same ? aiSessionKey : ''), same ? aiSavedKey : rememberedAiKey(settings));
    if (same && !key && configured === aiSettings && settings.model === configured.model) aiIssue = '';
    return result;
  }

  function sendAiCompletion(context: AiContext) {
    if (aiSettings.provider === 'copilot' && !aiCopilotAuthorized) throw new Error('Connect GitHub Copilot in AI Completion settings.');
    if (aiProviders[aiSettings.provider].keyRequired && !aiSessionKey && !aiSavedKey) throw new Error('Add or repair the API key in AI Completion settings.');
    return completeAi(aiCredentialScope(), aiSettings, aiSessionKey, context, aiSavedKey);
  }

  function persistLayout() {
    // Keep the legacy projection readable, but restore by stable keys so two
    // tabs can show the same note or gallery without sharing their history.
    const tabViews = tabs.map(tab => ({ key: tab, view: tab === activeTab ? captureView(tabView(tab)) : tabView(tab), activity: tabActivity.get(tab) }));
    const ids = tabViews.map(({ view }) => 'id' in view ? view.id : '');
    try { localStorage.setItem(layoutKey, JSON.stringify({ active, tabs: ids, tabActivity: Object.fromEntries(tabViews.map(({ activity }, i) => [ids[i], activity])), activeTab, tabViews, recent, positions, live, modal, lineNumbers, rail, railView, railWidth, editorWidth, editorFontSize, spellcheck, readableWidth, gallerySize, searchLayout, searchSort, searchMatchCase, fileTreeSort, gallerySort })); }
    catch { /* Layout is optional; apart from search queries, it never holds note text. */ }
  }

  function markTabUsed(id: string) {
    if (id) tabActivity.set(id, { lastUsed: Date.now(), pinned: tabActivity.get(id)?.pinned ?? false });
  }

  function toggleTabPin(id: string) {
    if (!tabs.includes(id)) return;
    tabActivity.set(id, { lastUsed: Date.now(), pinned: !tabActivity.get(id)?.pinned });
    persistLayout();
  }

  function pruneTabs(protectedTabs: ReadonlySet<string>) {
    const kept = tabsToKeep(tabs, tabActivity, Date.now(), id => {
      const note = tabNote(id);
      const session = sessions.get(note);
      const workbook = fileSessions.get(note);
      return protectedTabs.has(id) || closingTabs.has(id) || workbook?.dirty === true || workbook?.saving === true || (!!session &&
        (session.text !== session.saved || !!session.pending || !!session.error));
    });
    if (kept === tabs) return false;
    const ids = new Set(kept);
    for (const id of tabs) if (!ids.has(id)) { tabActivity.delete(id); tabHistories.delete(id); }
    // Only remove sidebar entries, not notes or cached editor state (undo, etc).
    tabs = kept;
    return true;
  }

  function checkIdleTabs() {
    if (!loaded || switchingWorkspace || vaultChanging || quitting || tabDrag || noteMenu || nativeMenuOpen) return;
    const focused = document.activeElement?.closest<HTMLElement>('[data-tab-key]')?.dataset.tabKey;
    if (pruneTabs(new Set([activeTab ?? '', focused ?? '', openingNote?.tab ?? '']))) persistLayout();
  }

  function rememberView(note: string, view: EditorView) {
    const position = currentPosition(view);
    positions[note] = position;
    if (note === active) cursorLine = view.state.doc.lineAt(position.head).number;
    clearTimeout(positionTimer);
    positionTimer = setTimeout(persistLayout, 110);
  }

  function rememberPosition() { if (editor && active) rememberView(active, editor); }

  function destroyEditor() {
    if (!editor) return;
    rememberPosition();
    if (activeTab && tabActivity.has(activeTab)) markTabUsed(activeTab);
    removeVimPrompt?.();
    removeVimPrompt = undefined;
    editor.destroy();
    editor = undefined;
  }

  function configureView(view: EditorView) {
    const effects = [];
    const markdown = previewMode.get(view.state);
    if (markdown) {
      if (view.state.facet(propertyControls) !== propertyActions || view.state.facet(propertyDisplay) !== propertiesMode || view.state.facet(propertyTypes) !== propertySchema) {
        effects.push(propertyView.reconfigure([propertyControls.of(propertyActions), propertyDisplay.of(propertiesMode), propertyTypes.of(propertySchema)]));
      }
      if ((markdown === livePreview) !== live) effects.push(previewMode.reconfigure(live ? livePreview : sourceDisplay));
    }
    if ((vimMode.get(view.state) === vimEditing) !== modal) effects.push(vimMode.reconfigure(modal ? vimEditing : []));
    if ((lineNumberMode.get(view.state) === numberedGutter) !== lineNumbers) effects.push(lineNumberMode.reconfigure(lineNumbers ? numberedGutter : []));
    const spellcheckExtension = markdown && spellcheck ? spellcheckOn : spellcheckOff;
    if (spellcheckMode.get(view.state) !== spellcheckExtension) effects.push(spellcheckMode.reconfigure(spellcheckExtension));
    if (effects.length) view.dispatch({ effects });
  }

  function replaceSummary(note: NoteSummary) {
    const previous = card(note.id);
    if (!previous) summaries = [...summaries.slice(0, 4), note, ...summaries.slice(4)];
    // Opening an unchanged note must not rebuild the file tree and gallery.
    else if (reuseFiles([previous], [{ ...previous, ...note }])[0] !== previous) summaries = summaries.map(n => n.id === note.id ? note : n);
  }

  function scheduleSave(id: string, session: Session) {
    clearTimeout(session.timer);
    if (id === active) status = 'Unsaved changes';
    session.timer = setTimeout(() => { void flush(id); }, 430);
  }

  async function flush(id: string): Promise<boolean> {
    if (discarding.has(id)) return true;
    const workbook = fileSessions.get(id);
    if (workbook) return workbook.flush();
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
      if (closeProblem?.id === id && session.text === text) closeProblem = undefined;
      replaceSummary(note.summary);
      if (editor) {
        if (active !== id) editor.dispatch({ effects: refreshEmbeddedNote.of(id) });
        for (const query of editor.dom.querySelectorAll(embeddedQueries)) query.dispatchEvent(new Event('writeback-refresh-query'));
      }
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
    if (quitting || switchingWorkspace || vaultChanging) return;
    quitting = true;
    // Stop input before taking the final save snapshot. A failed save leaves
    // the working buffer available rather than discarding it on quit.
    await tick();
    rememberPosition();
    persistLayout();
    persistVaultExpanded();
    try {
      const ids = bufferIds();
      if (discard) {
        // Do not start new writes; let writes already handed to the OS finish.
        for (const [id, session] of sessions) {
          discarding.add(id);
          clearTimeout(session.timer);
        }
        await Promise.all([...sessions.values()].map(session => session.pending));
        await Promise.all([...fileSessions.values()].map(workbook => workbook.settle()));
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
    const pending = pendingAttachments.get(update.view);
    if (pending && update.docChanged) {
      const mapped = mapAttachmentRange(pending, update.changes);
      if (pending.from !== pending.to && update.changes.touchesRange(pending.from, pending.to)) mapped.to = mapped.from;
      Object.assign(pending, mapped);
    }
    const session = sessions.get(id);
    if (!session) return;
    session.state = update.state;
    if (update.docChanged) {
      const leading = (doc: EditorState['doc']) => {
        if (!/^\uFEFF?---[\t ]*$/.test(doc.line(1).text)) return '';
        const source = doc.sliceString(0, 64_001);
        const block = propertyBlock(source);
        return block ? source.slice(0, block.end) : '';
      };
      const prefix = leading(update.state.doc);
      if (previewMode.get(update.state) && prefix !== leading(update.startState.doc)) draftAliases = new Map([...draftAliases, [id, aliasesIn(prefix)]]);
      session.text = update.state.sliceDoc();
      if (id === active && activeDelimiter) tableText = session.text;
      scheduleSave(id, session);
    }
    if ((update.docChanged || update.selectionSet) && active === id && editor === update.view) rememberView(id, update.view);
  }

  async function openNote(id: string, heading?: string, focus = true, options?: { hit?: NoteHit; offset?: number; reload?: boolean; created?: Note; replaceTab?: boolean; tab?: string; historyIndex?: number; openedFrom?: NoteLocation['openedFrom'] }) {
    if (!id || discarding.has(id)) return;
    noteNavigator = undefined;
    // Returning to a tab or history entry must not launch another app.
    if (card(id)?.generic && !fileSessions.has(id) && options?.historyIndex === undefined && !options?.reload) {
      // A double-click or a held key is still one request.
      const now = performance.now();
      const repeated = externalOpen?.id === id && now - externalOpen.at < 1000;
      externalOpen = { id, at: now };
      if (!repeated) await openManagedFile(id);
      return;
    }
    const from = active;
    const sourceTab = activeTab;
    const existing = options?.tab ?? tabWithNote(id);
    const reuse = sourceTab && (!from && !galleryVisible && !searchVisible || options?.replaceTab && !tabActivity.get(sourceTab)?.pinned);
    const tab = existing ?? (reuse ? sourceTab : nextTabKey());
    const oldHistory = historyFor(tab);
    const index = options?.historyIndex ?? (existing && !heading && !options?.hit && options?.offset === undefined && tabNote(tab) === id ? oldHistory.index : undefined);
    const savedLocation = index === undefined ? undefined : oldHistory.entries[index];
    if (index !== undefined && (!savedLocation || !('id' in savedLocation) || savedLocation.id !== id)) return;
    const restoring = tab !== sourceTab || index !== oldHistory.index || from !== id;
    const replay = restoring && savedLocation && 'id' in savedLocation ? savedLocation : undefined;
    const startParked = options?.openedFrom !== undefined || replay?.openedFrom !== undefined;
    const resume = !options?.reload ? replay?.resume : undefined;
    let destination = replay?.position ?? options?.hit;
    heading ??= replay?.heading;
    const ordinal = ++openOrdinal;
    openingNote = { tab, ordinal };
    const attachment = card(id)?.attachment || fileSessions.has(id);
    try {
      const boardPath = vaultPath(card(id));
      if (attachment && boardPath && isBoard(boardPath) && !card(id)?.generic && !fileSessions.has(id) && workspaceInfo.kind === 'folder') {
        const board = await openBoard(workspaceInfo.root, boardPath, card(id)!.modifiedMs);
        if (ordinal !== openOrdinal) return;
        // Without readable board data, this is shown as an ordinary picture.
        if (board) fileSessions.set(id, board);
      }
      let session = sessions.get(id);
      if (!attachment && (!session || options?.reload)) {
        const previousText = session?.text;
        const note = options?.created ?? await desktop.read(id);
        if (ordinal !== openOrdinal) return;
        if (options?.reload && session) {
          if (session.pending || session.text !== previousText || session.text !== session.saved) return;
          if (note.revision === session.revision) { replaceSummary(note.summary); return; }
        }
        // Vault IDs are path-derived. Keep callbacks attached to the session
        // when a move changes its ID, so Vim, undo, and the mounted view survive.
        const identity = session?.identity ?? { id };
        const format = textFormat(note.summary.path);
        const source = format && format !== 'markdown';
        const language = source ? await loadSourceLanguage(format)?.catch(() => undefined) : undefined;
        if (ordinal !== openOrdinal || options?.reload && session &&
            (session.pending || session.text !== previousText || session.text !== session.saved)) return;
        const start = positions[id] ?? { anchor: 0, head: 0 };
        const updateHooks = { onUpdate: (update: ViewUpdate) => editorUpdate(identity.id, update), onParkedEscape: returnToGallery };
        const state = source ? newSourceState(note.text, start, modal, updateHooks, language)
          : newEditorState(note.text, start, live, modal, {
          ...updateHooks,
          ai: {
            mode: () => aiSettings.mode === 'automatic' && (aiIssue || (aiSettings.provider === 'copilot' ? !aiCopilotAuthorized
              : aiProviders[aiSettings.provider].keyRequired && !aiSessionKey && !aiSavedKey)) ? 'manual' : aiSettings.mode,
            allowed: () => active === identity.id && (workspaceInfo.kind !== 'folder' || identity.id.startsWith('vault-')) &&
              !galleryVisible && !openingNote && !switchingWorkspace && !quitting && !vaultChanging && !settingsOpen && !palette && !nativeMenuOpen,
            generation: () => aiGeneration,
            request: sendAiCompletion,
            report: result => {
              if (result === 'No AI completion returned.') { message = result; aiIssue = ''; }
              else aiIssue = result;
            },
          },
          follow: (target, section, relative, inNewTab) => followLink(target, section, identity.id, inNewTab, relative),
          wiki: { resolve: previewLinks, source: id },
          linkCompletion: caretCompletionSource(async ({ kind, query, from, to }, state) => {
            const workspace = workspaceInfo;
            if (kind === 'tag') {
              // The index overlays unsaved notes. Omit the token being typed,
              // so it doesn't appear as its own suggestion or change the cache key.
              const draft = state.sliceDoc(0, from) + state.sliceDoc(to);
              const tags = await completionTags(identity.id, draft);
              return workspaceInfo === workspace ? caretTagChoices(tags, query) : [];
            }
            await loadAliasCatalog();
            if (workspaceInfo !== workspace) return [];
            return caretNoteChoices(kind, query, {
              notes: summaries, recent, aliases: knownAliases, source: identity.id,
              vaultPath, resolve: previewLinks, fallback: note => wikiText(note.id),
            });
          }),
          query: (query) => {
            const drafts = searchDrafts();
            return embeddedQuery(query, term => desktop.search(term, drafts));
          },
          embeds: {
            read: async (target) => {
              const draft = sessions.get(target);
              return draft && draft.text !== draft.saved ? draft.text : (await desktop.read(target)).text;
            },
            follow: (source, target, heading, inNewTab, relative) => followLink(target, heading, source, inNewTab, relative),
            image: readVaultImage,
          },
          searchTag: searchForTag,
          openWeb: url => { void desktop.openWeb(url).catch(reason => { error = String(reason); }); },
          loadImage: id.startsWith('vault-') ? (path, wiki) => readVaultImage(identity.id, path, wiki) : undefined,
          linkMenu: (event, target, section, relative, source) => {
            const from = source ?? identity.id;
            const resolved = fileLink(target, from, relative);
            if (resolved) void showNoteMenu(event, resolved, section, undefined, navigateLinkedNote);
            else if (workspaceInfo.kind === 'folder' && missingLinkDestination(summaries, from, target)) {
              void showContextMenu(event, [{ label: 'Create linked note', run: () => followLink(target, section, from, false, relative) }]);
            } else { event.preventDefault(); message = `No unique vault file found for “${target}”.`; }
          },
        });
        session = { identity, path: vaultPath(note.summary), state, text: note.text, saved: note.text, revision: note.revision };
        sessions.set(id, session);
        if (!source) draftAliases = new Map([...draftAliases, [id, aliasesIn(note.text)]]);
        replaceSummary(note.summary);
      }
      if (tab === sourceTab && from && from !== id) {
        if (fileSessions.has(from)) {
          const saved = await flush(from);
          if (ordinal !== openOrdinal) return;
          if (!saved) { error = fileSessions.get(from)?.problem ?? 'Could not save the file.'; return; }
        }
        const previous = sessions.get(from);
        while (previous && (previous.text !== previous.saved || previous.pending)) {
          const saved = await flush(from);
          if (ordinal !== openOrdinal) return;
          if (!saved) {
            error = `Could not open the note in this tab because the current note could not be saved. ${previous.error ?? ''}`;
            return;
          }
        }
      }
      if (ordinal !== openOrdinal) return;
      if (options?.offset !== undefined && session) {
        const offset = Math.min(session.state.doc.length, Math.max(0, options.offset));
        const line = session.state.doc.lineAt(offset);
        destination = { line: line.number, column: offset - line.from };
      }
      if (restoring) snapshotTab();
      const history = historyFor(tab);
      const leavingGallery = galleryVisible;
      if (leavingGallery) galleryCards?.clearSelection();
      if (from && from !== id) { destroyEditor(); void flush(from); }
      addTab(tab);
      if (index !== undefined) {
        let entries = history.entries;
        const entry = entries[index];
        if (options?.openedFrom && entry && 'id' in entry && entry.openedFrom !== options.openedFrom) {
          entries = entries.map((item, i) => i === index ? { ...entry, openedFrom: options.openedFrom } : item);
        }
        tabHistories.set(tab, { entries, index });
      } else {
        // Opening a note on a fresh launcher fills it; a launcher reached
        // through Gallery history remains a normal Back/Forward stop.
        const origin = history.entries.length === 1 && tabNote(tab) === newTab && 'id' in tabView(tab)
          ? emptyViewHistory : history;
        tabHistories.set(tab, visitView(origin, { id, heading, position: destination && { line: destination.line, column: destination.column }, openedFrom: options?.openedFrom }));
      }
      if (attachment) {
        const page = heading && new URLSearchParams(heading).get('page');
        attachmentPage = page && /^[1-9]\d{0,6}$/.test(page) ? Number(page) : undefined;
        if (from === id && attachmentPage) attachmentViewer?.goToPage(attachmentPage);
      }
      const scroll = resume?.scroll ?? positions[id]?.scroll ?? 0;
      if (leavingGallery && options?.tab === sourceTab && index === undefined) railView = 'tabs';
      activeTab = tab;
      if (from !== id) tableSource = false;
      tableText = session && tableDelimiter(card(id)?.path) ? session.text : '';
      active = id;
      markTabUsed(tab);
      recent = [id, ...recent.filter(note => note !== id)].slice(0, 24);
      revealInTree(vaultPath(card(id)));
      await tick();
      if (ordinal !== openOrdinal || active !== id) return;
      if (attachment) {
        error = '';
        message = '';
        persistLayout();
        if (focus) {
          if (activeBoard) boardViewer?.focus();
          else if (activeWorkbookPath) workbookViewer?.focus(!startParked);
          else void attachmentViewer?.focus();
        }
        return;
      }
      if (!session || !editorHost) return;
      const switching = !editor || options?.reload;
      if (!editor) {
        const view = new EditorView({ state: session.state, parent: editorHost });
        editor = view;
        const identity = session.identity;
        view.scrollDOM.addEventListener('scroll', () => rememberView(identity.id, view), { passive: true });
      } else if (options?.reload) editor.setState(session.state);
      const view = editor;
      configureView(view);
      configureWiki(view, id, previewLinks);
      if (ordinal === openOrdinal) {
        error = session.error ?? '';
        status = session.error ? 'Not saved' : session.text === session.saved ? 'Saved locally' : 'Unsaved changes';
        configureVimPrompt();
      }
      const hasHeading = !resume && heading && previewMode.get(view.state) ? gotoHeading(view, heading) : false;
      if (!resume && heading && !hasHeading) message = `Heading not found: ${heading}`;
      if (resume) {
        const anchor = Math.min(view.state.doc.length, resume.anchor);
        const head = Math.min(view.state.doc.length, resume.head);
        const selected = view.state.selection.main;
        if (selected.anchor !== anchor || selected.head !== head) view.dispatch({ selection: { anchor, head } });
      } else if (destination) {
        const line = view.state.doc.line(Math.min(view.state.doc.lines, destination.line));
        const anchor = Math.min(line.to, line.from + destination.column);
        const folds: ReturnType<typeof unfoldEffect.of>[] = [];
        foldedRanges(view.state).between(anchor, anchor, (from, to) => { if (anchor > from && anchor <= to) folds.push(unfoldEffect.of({ from, to })); });
        view.dispatch({ selection: { anchor }, effects: [...folds, EditorView.scrollIntoView(anchor, { y: 'center' })] });
      }
      if (startParked) parkCaret(view);
      if (resume || switching && !hasHeading && !destination) {
        view.scrollDOM.scrollTop = scroll;
        requestAnimationFrame(() => {
          if (ordinal === openOrdinal && editor === view) { view.scrollDOM.scrollTop = scroll; rememberView(session.identity.id, view); }
        });
      }
      if (active === id) cursorLine = view.state.doc.lineAt(view.state.selection.main.head).number;
      persistLayout();
      if (focus) {
        await tick();
        if (ordinal === openOrdinal && active === id) {
          if (showTable) tableGrid?.focus(!startParked);
          else if (startParked) focusParkedCaret(view);
          else view.focus();
          const cm = options?.created && modal ? getCM(view) : null;
          if (cm && !cm.state.vim?.insertMode) Vim.handleKey(cm, 'i', 'user');
        }
      }
    } catch (e) { if (ordinal === openOrdinal) error = String(e); }
    finally { if (openingNote?.ordinal === ordinal) openingNote = undefined; }
  }

  function discardWorkbook(id: string) {
    fileSessions.delete(id);
    if (closeProblem?.id === id) closeProblem = undefined;
    if (!card(id)) remapVaultEntries(new Map([[id, undefined]]));
    if (active === id || !active) error = '';
  }

  function editTable(text: string) {
    if (!editor || !showTable || text === tableText) return;
    const doc = editor.state.toText(text);
    const before = editor.state.doc.toString(), after = doc.toString();
    let from = 0, to = before.length, end = after.length;
    while (from < to && from < end && before[from] === after[from]) from++;
    while (to > from && end > from && before[to - 1] === after[end - 1]) { to--; end--; }
    if (to !== from || end !== from) editor.dispatch({ changes: { from, to, insert: doc.slice(from, end) }, userEvent: 'input.table' });
  }

  async function toggleTableSource() {
    tableSource = !tableSource;
    await tick();
    if (showTable) tableGrid?.focus();
    else { editor?.requestMeasure(); editor?.focus(); }
  }

  function leaveEditor(save = true) {
    noteNavigator = undefined;
    const ordinal = ++openOrdinal;
    const previous = active;
    destroyEditor();
    if (previous && save) void flush(previous);
    active = newTab;
    status = '';
    error = '';
    message = '';
    return ordinal;
  }

  function focusGallery() {
    galleryCrumb?.focus({ preventScroll: true });
  }

  function toggleGallery() {
    if (!loaded || workspaceInfo.kind !== 'folder' || quitting || switchingWorkspace || vaultChanging) return;
    if (!galleryVisible) {
      const last = viewHistory.entries.slice(0, viewHistory.index + 1).reverse().find(entry => 'galleryPath' in entry);
      void showGallery(last && 'galleryPath' in last ? nearestGalleryPath(last.galleryPath) : '');
      return;
    }
    let index = viewHistory.index - 1;
    for (; index >= 0; index--) {
      const entry = viewHistory.entries[index];
      if (!('galleryPath' in entry) && viewExists(entry)) break;
    }
    if (index >= 0) goInHistory(index);
    else if (activeTab) {
      // A gallery restored from disk has no earlier session history.
      const history = viewHistory;
      tabHistories.set(activeTab, { entries: [launcherLocation, ...history.entries], index: history.index + 1 });
      goInHistory(0);
    }
  }

  async function showGallery(next: string, tab = activeTab ?? nextTabKey(), index?: number, focus = true) {
    if (workspaceInfo.kind !== 'folder' || (tab === activeTab && galleryVisible && next === galleryPath && index === undefined)) return;
    if (tab !== activeTab || next !== galleryPath) galleryCards?.clearSelection();
    const previous = tab === activeTab && galleryVisible ? galleryPath : undefined;
    const returningNote = tab === activeTab && index === backTarget && galleryReturn?.galleryPath === next && 'id' in activeLocation
      ? activeLocation.id : undefined;
    snapshotTab();
    const ordinal = leaveEditor();
    const history = historyFor(tab);
    const origin = history.entries.length ? history : visitView(emptyViewHistory, launcherLocation);
    const previousVisit = [...origin.entries].reverse().find(entry => 'galleryPath' in entry && entry.galleryPath === next);
    const location = { galleryPath: next, scroll: previousVisit && 'galleryPath' in previousVisit ? previousVisit.scroll : undefined };
    addTab(tab);
    if (index === undefined) tabHistories.set(tab, visitView(origin, location));
    else {
      const entries = history.entries.slice();
      const entry = entries[index];
      if (entry && 'galleryPath' in entry && entry.galleryPath !== next) entries[index] = { galleryPath: next };
      tabHistories.set(tab, { entries, index });
    }
    activeTab = tab;
    markTabUsed(tab);
    drawer = false;
    await tick();
    const frame = galleryFrame;
    if (ordinal !== openOrdinal || !frame) return;
    const saved = tabView(tab);
    frame.scrollTop = 'galleryPath' in saved ? saved.scroll ?? 0 : 0;
    persistLayout();
    if (!focus) return;
    // The retained Gallery is no longer inert. Restore focus to the card
    // without disturbing the scroll position just restored from history.
    const noteCard = returningNote && frame.querySelector<HTMLButtonElement>(`[data-gallery-note="${CSS.escape(returningNote)}"]`);
    if (noteCard) { noteCard.focus({ preventScroll: true }); return; }
    const target = previous && parentPath(previous) === next && [...frame.querySelectorAll<HTMLElement>('[data-gallery-folder]')]
      .find(card => card.dataset.galleryFolder === previous);
    if (target) {
      target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
      target.focus({ preventScroll: true });
    } else focusGallery();
  }

  function openGalleryNote(id: string, inNewTab = false) {
    if (activeTab) void openNote(id, undefined, true, { tab: inNewTab ? undefined : activeTab, openedFrom: 'gallery' });
  }

  function openTreeNote(id: string, inNewTab = false, focus = true) {
    // Peeking while moving through the tree must not launch other apps.
    if (!focus && card(id)?.generic) return;
    void openNote(id, undefined, focus, { replaceTab: !inNewTab, openedFrom: 'tree' });
  }

  async function readGalleryAttachment(path: string) {
    if (workspaceInfo.kind !== 'folder') throw new Error('Open a vault folder first.');
    const { root } = workspaceInfo;
    return readFileOnce(root, path, card(`attachment:${path}`)?.modifiedMs, () => desktop.readAttachment(root, path));
  }

  /** An image or attachment embedded in a note. */
  async function readVaultImage(id: string, path: string, wiki: boolean) {
    const read = () => desktop.vaultImage(id, path, wiki);
    const source = vaultPath(card(id));
    const file = source && workspaceInfo.kind === 'folder' ? resolveAttachment(path, source, wiki) : undefined;
    if (!file?.path || workspaceInfo.kind !== 'folder') return read();
    const { root } = workspaceInfo, { path: found } = file;
    // Read exactly the file the link resolves to; native lookup only covers files newer than the catalog.
    // Link targets keep old timestamps, so look up the current one.
    return readFileOnce(root, found, card(file.id)?.modifiedMs, () => desktop.readAttachment(root, found).catch(reason => read().catch(() => { throw reason; })));
  }

  async function readGalleryPreview(id: string) {
    const session = sessions.get(id);
    if (session && session.text !== session.saved) return session.text;
    return (await desktop.read(id)).text;
  }

  function focusLauncher() {
    void tick().then(() => { if (!active && !galleryVisible && !searchVisible) launcher?.focus(); });
  }

  function showNewTab() {
    if (!loaded || quitting) return;
    const blank = tabs.find(tab => !historyFor(tab).entries.length);
    const tab = blank ?? nextTabKey();
    addTab(tab);
    void activateTab(tab);
  }

  async function activateTab(tab: string, focus = true, replayIndex?: number) {
    if (!tabs.includes(tab)) return;
    const history = historyFor(tab);
    const index = replayIndex ?? history.index;
    const view = history.entries[index] ?? launcherLocation;
    if ('galleryPath' in view) await showGallery(nearestGalleryPath(view.galleryPath), tab, index, focus);
    else if ('searchQuery' in view) await openSearch(view.searchQuery, tab, index, focus);
    else if (view.id) await openNote(view.id, undefined, focus, { tab, historyIndex: index });
    else {
      snapshotTab();
      leaveEditor();
      activeTab = tab;
      if (replayIndex !== undefined) tabHistories.set(tab, { ...historyFor(tab), index });
      markTabUsed(tab);
      persistLayout();
      if (focus) focusLauncher();
    }
  }

  function rememberClosedTab(history: ViewHistory, pinned: boolean) {
    const view = history.entries[history.index];
    if (!view || ('id' in view && !view.id)) return;
    closedTabs = [{ history, pinned }, ...closedTabs].slice(0, 20);
  }

  function reopenClosedTab() {
    while (closedTabs.length) {
      const [closed, ...remaining] = closedTabs;
      closedTabs = remaining;
      const view = closed.history.entries[closed.history.index];
      if (!view || !viewExists(view)) continue;
      const tab = nextTabKey();
      addTab(tab);
      tabHistories.set(tab, remapViewHistory(closed.history, item => viewExists(item) ? item : undefined));
      tabActivity.set(tab, { pinned: closed.pinned, lastUsed: Date.now() });
      void activateTab(tab);
      return;
    }
  }

  async function closeOtherTabs() {
    const keep = activeTab;
    if (!keep) return;
    for (const tab of [...tabs]) {
      if (tab === keep || tabActivity.get(tab)?.pinned || !tabs.includes(tab)) continue;
      await closeTab(tab);
      if (tabs.includes(tab) || activeTab !== keep) return;
    }
  }

  async function closeTab(tab: string, discard = false) {
    if (quitting || closingTabs.has(tab) || !tabs.includes(tab)) return;
    const workbookId = tabNote(tab);
    const workbook = fileSessions.get(workbookId);
    if (workbook && !tabs.some(other => other !== tab && tabNote(other) === workbookId)) {
      closingTabs.add(tab);
      try {
        if (discard) await workbook.settle();
        else if (!await flush(workbookId)) {
          closeProblem = { id: workbookId, text: `Could not save the file. The tab is still available. ${workbook.problem}` };
          return;
        }
        // Saving a new whiteboard gives it a file, and so another ID.
        const id = tabNote(tab);
        fileSessions.delete(id);
        if (!card(id)) recent = recent.filter(other => other !== id);
      } finally { closingTabs.delete(tab); }
    }
    const index = tabs.indexOf(tab);
    if (quitting || closingTabs.has(tab) || index < 0) return;
    const before = tabs[index - 1], after = tabs[index + 1];
    const id = tabNote(tab);
    const session = sessions.get(id);
    const wasActive = activeTab === tab;
    const wasOpening = openingNote?.tab === tab && openingNote.ordinal === openOrdinal;
    // Note buffers are shared; do not discard edits underneath another tab.
    discard = discard && !tabs.some(other => other !== tab && tabNote(other) === id);
    closingTabs.add(tab);
    if (discard) discarding.add(id);
    if (closeProblem?.id === id) closeProblem = undefined;
    if (wasActive) { snapshotTab(); leaveEditor(false); activeTab = undefined; }
    else if (wasOpening) ++openOrdinal;
    const activity = tabActivity.get(tab);
    const history = historyFor(tab);
    tabs = tabs.filter(key => key !== tab);
    tabActivity.delete(tab);
    tabHistories.delete(tab);
    persistLayout();
    if (wasActive || (wasOpening && !activeTab)) {
      const next = after ?? before;
      if (next !== undefined) void activateTab(next);
      else focusLauncher();
    }
    try {
      if (discard && session) {
        clearTimeout(session.timer);
        if (session.pending) await session.pending;
        clearTimeout(session.timer);
        sessions.delete(id);
        const aliases = new Map(draftAliases);
        aliases.delete(id);
        draftAliases = aliases;
        aliasCatalogFor = undefined;
      } else if (session && (session.pending || session.text !== session.saved)) {
        // Keep the entire editor state until the save is settled. A failure
        // restores only this tab, without rolling back newer sidebar actions.
        let saved: boolean;
        do { saved = await flush(id); }
        while (saved && session.text !== session.saved && !discarding.has(id));
        if (saved) { rememberClosedTab(history, activity?.pinned ?? false); return; }
        if (!tabs.includes(tab)) {
          const afterIndex = after === undefined ? -1 : tabs.indexOf(after);
          const beforeIndex = before === undefined ? -1 : tabs.indexOf(before);
          const slot = afterIndex >= 0 ? afterIndex : beforeIndex >= 0 ? beforeIndex + 1 : Math.min(index, tabs.length);
          tabs = [...tabs.slice(0, slot), tab, ...tabs.slice(slot)];
          tabHistories.set(tab, history);
          if (activity) tabActivity.set(tab, activity);
          else markTabUsed(tab);
          persistLayout();
        }
        closeProblem = { id, text: `Could not save ${card(id)?.title ?? 'the note'}. The tab is still available. ${session.error ?? ''}` };
        return;
      }
      if (!discard) rememberClosedTab(history, activity?.pinned ?? false);
    } finally {
      closingTabs.delete(tab);
      if (discard && !quitting) discarding.delete(id);
    }
  }

  function closeTabOrWindow() {
    if (!loaded) return;
    if (tabs.length) void closeTab(activeTab ?? tabs[0]);
    else void nativeWindow.close().catch(e => { error = String(e); });
  }

  function switchLive(value: boolean, keepPlace = true) {
    if (activeSource) return;
    const changed = live !== value;
    live = value;
    const view = editor;
    const change = () => {
      if (view) configureView(view);
      if (!settingsOpen) view?.focus();
    };
    if (view && changed && keepPlace) keepLinesInPlace(view, change);
    else change();
    persistLayout();
  }

  function toggleLineNumbers() {
    lineNumbers = !lineNumbers;
    if (editor) configureView(editor);
    persistLayout();
  }

  function toggleSpellcheck() {
    spellcheck = !spellcheck;
    if (editor) configureView(editor);
    persistLayout();
  }

  function toggleReadableWidth() {
    readableWidth = !readableWidth;
    persistLayout();
  }

  function setEditorFont(size: number) {
    editorFontSize = clampFontSize(size);
    persistLayout();
  }

  function insertLocalDateOrTime(view: EditorView, time: boolean) {
    const now = new Date();
    const two = (n: number) => String(n).padStart(2, '0');
    insertAtSelection(view, time ? `${two(now.getHours())}:${two(now.getMinutes())}` : `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`);
  }

  function nativeFilePath(root: string, path: string) {
    return isWindows ? `${root.replace(/[\\/]+$/, '')}\\${path.replace(/\//g, '\\')}` : `${root.replace(/\/+$/, '')}/${path}`;
  }

  function neighborNotes(path: string) {
    const folder = parentPath(path);
    return summaries.filter(note => !note.attachment && vaultPath(note) && parentPath(note.path!) === folder)
      .sort((a, b) => baseName(a.path!).localeCompare(baseName(b.path!), undefined, { numeric: true }) || a.path!.localeCompare(b.path!));
  }

  async function openManagedFile(id: string) {
    const workspace = workspaceInfo;
    try {
      while (sessions.get(id)?.text !== sessions.get(id)?.saved) {
        if (!await flush(id)) { error = 'Save pending edits before opening this file in another app.'; return; }
      }
      if (workspaceInfo === workspace && !switchingWorkspace && !quitting) await desktop.openFileInDefaultApp(id);
    } catch (reason) { error = String(reason); }
  }

  function appCommands(): AppCommand[] {
    const view = !galleryVisible ? editor : undefined;
    const id = active;
    const note = activeNote;
    const path = !galleryVisible ? activePath : undefined;
    const tab = activeTab;
    const trigger = paletteTrigger ?? document.activeElement;
    const table = view ? tablePaletteCommands(trigger, view) : [];
    const editorCommands = view && !trigger?.closest('.wb-table-editor')
      ? editorPaletteCommands(view, { write: writeClipboard, error: () => { error = 'Could not copy the selected lines.'; } }, !activeSource) : [];
    const target = view && !activeSource && !table.length ? linkAt(view.state, view.state.selection.main.head) : undefined;
    const withView = (run: (view: EditorView) => void) => () => { if (view && editor === view && active === id && !galleryVisible) run(view); };
    const vaultRoot = workspaceInfo.kind === 'folder' ? workspaceInfo.root : undefined;
    const fileActions = path && vaultRoot ? { path, root: vaultRoot } : undefined;
    const managedFile = fileActions || (workspaceInfo.kind === 'preview' && note && note.group !== 'Files');
    const folder = galleryVisible ? galleryPath : path ? parentPath(path) : '';
    const adjacent = path && view ? neighborNotes(path) : [];
    const here = adjacent.findIndex(note => note.id === id);
    const previous = here > 0 ? adjacent[here - 1] : undefined;
    const next = here >= 0 ? adjacent[here + 1] : undefined;
    const chronological = [...adjacent].sort((a, b) => a.modifiedMs - b.modifiedMs);
    const dated = chronological.findIndex(note => note.id === id);
    const older = dated > 0 ? chronological[dated - 1] : undefined;
    const newer = dated >= 0 ? chronological[dated + 1] : undefined;
    const lastNote = recentNotes.find(note => !note.attachment);
    const atCursor = (newTab: boolean) => { if (target) followLink(target.id, target.heading, id, newTab, target.relative); };
    const noteCommands: AppCommand[] = activeNote?.attachment && !galleryVisible ? [
      { id: 'rename-note', label: 'Rename Attachment', run: renameActiveNote },
    ] : view ? [
      { id: 'find', label: 'Find in Current Note', icon: Search, shortcut: `${mod} F`, run: () => runShortcut('find') },
      { id: 'find-replace', label: 'Find and Replace in Current Note', keywords: 'search replace', run: withView(view => {
        openSearchPanel(view);
        view.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')?.focus();
      }) },
      { id: 'find-next', label: 'Find Next', run: () => runShortcut('find-next') },
      { id: 'find-previous', label: 'Find Previous', run: () => runShortcut('find-previous') },
      ...(!activeSource ? [
      { id: 'insert-embed', label: 'Insert Embed', keywords: 'transclude note attachment', run: () => { void showPicker('embed'); } },
      { id: 'insert-date', label: 'Insert Current Date', run: withView(view => insertLocalDateOrTime(view, false)) },
      { id: 'insert-time', label: 'Insert Current Time', run: withView(view => insertLocalDateOrTime(view, true)) },
      ...(target ? [
        { id: 'follow-link', label: 'Follow Internal Link Under Cursor', run: () => atCursor(false) },
        { id: 'follow-link-tab', label: 'Open Internal Link Under Cursor in New Tab', run: () => atCursor(true) },
      ] : []),
      { id: 'outline', label: 'Show Note Outline', keywords: 'headings go to section', run: withView(view => showNavigator('outline', view)) },
      { id: 'outgoing-links', label: 'Show Outgoing Links', run: withView(view => showNavigator('outgoing', view)) },
      ...(workspaceInfo.kind === 'folder' ? [{ id: 'backlinks', label: 'Show Backlinks', keywords: 'incoming links', run: withView(view => showNavigator('backlinks', view)) }] : []),
      { id: 'toggle-properties', label: propertiesMode === 'visible' ? 'Hide File Properties' : 'Show File Properties', keywords: 'frontmatter fold', run: withView(() => setPropertiesMode(propertiesMode === 'visible' ? 'hidden' : 'visible')) },
      { id: 'add-property', label: 'Add File Property', icon: Braces, shortcut: `${mod} ;`, keywords: 'frontmatter metadata', run: () => runShortcut('add-property') },
      { id: 'add-alias', label: 'Add Alias', icon: Plus, run: editAliases },
      { id: 'insert-wikilink', label: 'Insert Wikilink', icon: CornerDownRight, shortcut: `${mod} Shift K`, keywords: 'wiki link internal', run: () => runShortcut('link') },
      { id: 'insert-markdown-link', label: 'Insert Markdown Link', icon: CornerDownRight, keywords: 'url hyperlink', run: () => { if (editor) insertMarkdownLink(editor); } },
      { id: 'alias-mentions', label: 'Find Unlinked Alias Mentions', run: showAliasMentions },
      { id: 'live-preview', label: 'Switch to Live Preview', run: () => switchLive(true) },
      { id: 'source', label: 'Switch to Source Mode', run: () => switchLive(false) },
      ] : []),
      { id: 'save-note', label: 'Save Current Note', icon: FileText, shortcut: `${mod} S`, run: () => runShortcut('save') },
      { id: 'refresh-note', label: 'Refresh Note from Disk', run: () => runShortcut('refresh') },
      ...(path && !activeSource ? [{ id: 'duplicate-note', label: 'Duplicate Current Note', run: withView(view => { void duplicateCurrentNote(view, path); }) }] : []),
      ...(previous ? [{ id: 'previous-note-in-folder', label: 'Previous Note in Folder', keywords: 'neighbouring alphabetical', run: () => navigateNote(previous.id) }] : []),
      ...(next ? [{ id: 'next-note-in-folder', label: 'Next Note in Folder', keywords: 'neighbouring alphabetical', run: () => navigateNote(next.id) }] : []),
      ...(older ? [{ id: 'older-note-in-folder', label: 'Go to Older Note in Folder', keywords: 'neighbouring modified', run: () => navigateNote(older.id) }] : []),
      ...(newer ? [{ id: 'newer-note-in-folder', label: 'Go to Newer Note in Folder', keywords: 'neighbouring modified', run: () => navigateNote(newer.id) }] : []),
    ] : [];
    return [
      { id: 'quick-open', label: 'Quick Open', icon: Search, shortcut: `${mod} P`, keywords: 'jump switch note', run: () => runShortcut('quick-open') },
      { id: 'quick-open-new-tab', label: 'Quick Open in New Tab', keywords: 'switcher open file', run: () => { void showPicker('open-new'); } },
      { id: 'search-all', label: 'Search All Notes', icon: Search, shortcut: `${mod} Shift F`, keywords: 'text vault workspace', run: showSearch },
      { id: 'new-note', label: 'New Note', icon: Plus, shortcut: `${mod} N`, run: () => { void createNote(); } },
      { id: 'new-board', label: 'New Whiteboard', icon: PenLine, shortcut: `${mod} Shift N`, keywords: 'board canvas draw sketch handwrite', run: () => { void createBoard(); } },
      ...(templates.length ? [{ id: 'new-board-from-template', label: 'New Whiteboard from Template', icon: LayoutTemplate, keywords: 'board canvas', run: () => { void createBoardFromTemplate(); } }] : []),
      ...(tab ? [{ id: 'new-note-current-tab', label: 'New Note in Current Tab', run: () => { void createNote(true); } }] : []),
      ...(activeBoard && !galleryVisible ? [{ id: 'insert-embed', label: 'Insert Embed', keywords: 'attachment image pdf note file', run: () => { void showPicker('embed'); } },
        { id: 'insert-template', label: 'Insert Template', icon: LayoutTemplate, shortcut: `${alt} T`, keywords: 'whiteboard board reuse', run: () => { void showPicker('template'); } },
        ...(activeBoard.items.length ? [{ id: 'save-template', label: 'Save Whiteboard as Template', icon: LayoutTemplate, shortcut: `${alt} Shift T`, keywords: 'board reuse', run: () => requestTemplate() }] : [])] : []),
      ...noteCommands,
      ...table.map(command => ({ ...command, run: withView(command.run) })),
      ...editorCommands.map(command => ({ ...command, run: withView(command.run) })),
      ...(backTarget >= 0 ? [{ id: 'navigate-back', label: 'Navigate Back', keywords: 'history previous view', run: () => goInHistory(backTarget) }] : []),
      ...(forwardTarget >= 0 ? [{ id: 'navigate-forward', label: 'Navigate Forward', keywords: 'history next view', run: () => goInHistory(forwardTarget) }] : []),
      { id: 'vim-mode', label: modal ? 'Disable Vim Editing' : 'Enable Vim Editing', run: toggleVim },
      { id: 'line-numbers', label: 'Toggle Line Numbers', run: toggleLineNumbers },
      { id: 'spellcheck', label: spellcheck ? 'Disable Spellcheck' : 'Enable Spellcheck', run: toggleSpellcheck },
      { id: 'toggle-light-dark', label: darkMode.current ? 'Switch to Light Mode' : 'Switch to Dark Mode', keywords: 'toggle light dark mode theme appearance', run: () => setAppTheme(darkMode.current ? 'light' : 'dark') },
      ...(theme.preference !== 'system' ? [{ id: 'system-theme', label: 'Use System Theme', keywords: 'light dark mode appearance automatic', run: () => setAppTheme('system') }] : []),
      { id: 'readable-width', label: readableWidth ? 'Use Full Editor Width' : 'Use Readable Editor Width', keywords: 'toggle readable line length', run: toggleReadableWidth },
      ...(editorFontSize < 28 ? [{ id: 'font-larger', label: 'Increase Editor Font Size', run: () => setEditorFont(editorFontSize + 1) }] : []),
      ...(editorFontSize > 10 ? [{ id: 'font-smaller', label: 'Decrease Editor Font Size', run: () => setEditorFont(editorFontSize - 1) }] : []),
      ...(editorFontSize !== defaultFontSize ? [{ id: 'font-reset', label: 'Reset Editor Font Size', run: () => setEditorFont(defaultFontSize) }] : []),
      { id: 'browse-tags', label: 'Browse Tags', run: () => { void showTags(); } },
      ...(editor && activePath && !galleryVisible ? [
        { id: 'rename-note', label: 'Rename Current Note', run: () => { renameActiveNote(); } },
        ...(!activeSource ? [{ id: 'insert-attachment', label: 'Insert Attachment', icon: Paperclip, run: showAttachments }] : []),
      ] : []),
      { id: 'settings', label: 'Settings', shortcut: `${mod} ,`, keywords: 'preferences options', run: () => { void showSettings(); } },
      { id: 'sync-settings', label: 'Writeback Sync Settings', keywords: 'remote vault account download upload', run: () => { void showSettings('sync'); } },
      { id: 'ai-settings', label: 'Configure or Repair AI Completion', keywords: 'copilot ollama openai anthropic google llama auth settings', run: () => { void showSettings('ai'); } },
      ...(aiSettings.mode !== 'off' ? [{ id: 'ai-off', label: 'Turn Off AI Completion for This Workspace', run: () => { void applyAiSettings({ ...aiSettings, mode: 'off' }, '', 'session').catch(reason => message = String(reason)); } }] : []),
      ...(view && !activeSource && aiSettings.mode !== 'off' ? [{ id: 'ai-complete', label: 'Request AI Completion', shortcut: `${mod} Shift Enter`, run: withView(view => {
        view.focus();
        if (!requestAiCompletion(view)) message = 'Place a single caret in an editable Markdown note (in Vim, use Insert mode).';
      }) }] : []),
      { id: 'focus-mode', label: 'Toggle Focus Mode', run: toggleFocusMode },
      { id: 'open-file', label: 'Open File', run: showFiles },
      { id: 'browse-files', label: 'Browse Files', run: () => { void browseDirect(); } },
      { id: 'open-vault', label: 'Open Folder as Vault', run: () => { void openWorkspace(); } },
      ...switchable.filter(vault => vault.root !== accountRoot).map(({ root, label }) => ({ id: `switch-vault:${root}`, label: `Switch to ${label}`, keywords: 'vault open', run: () => { void openWorkspace(false, undefined, root); } })),
      { id: 'sidebar', label: 'Toggle Sidebar', icon: PanelLeftOpen, shortcut: `${mod} B`, run: toggleRail },
      ...(view ? [{ id: 'focus-note', label: 'Focus Current Note', run: withView(view => view.focus()) }]
        : lastNote ? [{ id: 'focus-last-note', label: 'Focus Last Note', run: () => navigateNote(lastNote.id) }] : []),
      ...(note && note.group !== 'Files' ? [{ id: 'copy-note-link', label: note.attachment ? 'Copy Attachment Link' : 'Copy Wikilink', run: () => { void copyNoteLink(id); } }] : []),
      ...(managedFile ? [
        { id: 'open-default-app', label: 'Open Current File in Default App', run: () => { void openManagedFile(id); } },
        { id: 'reveal-in-file-manager', label: 'Reveal Current File in File Manager', keywords: 'Finder Explorer OS system',
          run: () => { void desktop.revealFileInManager(id).catch(reason => { error = String(reason); }); } },
      ] : []),
      ...(fileActions ? [
        { id: 'copy-vault-path', label: 'Copy Vault-Relative Path', run: () => { void copyWorkspaceText(fileActions.path, 'file path'); } },
        { id: 'copy-full-path', label: 'Copy Full File Path', run: () => { void copyWorkspaceText(nativeFilePath(fileActions.root, fileActions.path), 'file path'); } },
        { id: 'reveal-in-tree', label: 'Reveal Current File in File Tree', run: () => { void focusFileTree(fileActions.path); } },
        { id: 'gallery-current-folder', label: 'Open Containing Folder in Gallery', run: () => { void showGallery(folder); } },
        { id: 'move-current-file', label: 'Move Current File to Folder', run: () => { void requestVaultAction({ kind: 'move', path: fileActions.path, entry: 'note' }); } },
        ...(canQuickArchive(fileActions.path) ? [{ id: 'quick-archive', label: 'Quick Archive', keywords: 'archive current file chuck next', run: () => { void quickArchive(fileActions.path, tab); } }] : []),
        { id: 'trash-current-file', label: 'Move Current File to Trash', keywords: 'delete remove', run: () => { void requestVaultAction({ kind: 'remove', path: fileActions.path, entry: 'note' }); } },
      ] : []),
      ...(workspaceInfo.kind === 'folder' ? [
        { id: 'file-tree', label: 'Focus File Tree', run: toggleFileTreeFocus },
        { id: 'gallery', label: galleryVisible ? 'Close Vault Gallery' : 'Open Vault Gallery', run: toggleGallery },
        { id: 'refresh-vault-files', label: 'Refresh Vault Files', run: () => { void refreshCatalog(); } },
        ...(vaultRoot ? [{ id: 'show-vault-trash', label: 'Show Vault Trash in File Manager', run: () => { void desktop.showVaultTrash(vaultRoot).catch(reason => { error = String(reason); }); } }] : []),
        { id: 'new-folder', label: 'New Folder', run: () => { void requestVaultAction({ kind: 'new-folder', parent: folder }); } },
        { id: 'new-note-in-folder', label: 'New Named Note in Current Folder', run: () => { void requestVaultAction({ kind: 'new-note', parent: folder }); } },
        ...(galleryVisible && galleryPath ? [{ id: 'gallery-parent', label: 'Go to Parent Folder in Gallery', run: () => { void showGallery(parentPath(galleryPath)); } }] : []),
      ] : []),
      { id: 'new-tab', label: 'New Tab', icon: Plus, shortcut: `${mod} T`, run: showNewTab },
      ...(tab ? [{ id: 'pin-tab', label: tabActivity.get(tab)?.pinned ? 'Unpin Current Tab' : 'Pin Current Tab', run: () => toggleTabPin(tab) }] : []),
      ...(tabs.length ? [{ id: 'close-tab', label: 'Close Tab', icon: X, shortcut: `${mod} W`, run: closeTabOrWindow }] : []),
      ...(tab && tabs.some(other => other !== tab && !tabActivity.get(other)?.pinned) ? [{ id: 'close-other-tabs', label: 'Close Other Unpinned Tabs', run: () => { void closeOtherTabs(); } }] : []),
      ...(closedTabs.some(({ history }) => viewExists(history.entries[history.index])) ? [{ id: 'reopen-closed-tab', label: 'Reopen Closed Tab', keywords: 'undo close', run: reopenClosedTab }] : []),
      ...(tabs.length > 1 ? [
        { id: 'next-tab', label: 'Next Tab', run: () => runShortcut('next-tab') },
        { id: 'previous-tab', label: 'Previous Tab', run: () => runShortcut('previous-tab') },
        { id: 'last-tab', label: 'Go to Last Tab', run: () => { void activateTab(tabs.at(-1)!); } },
        ...tabs.slice(0, 8).map((key, index) => ({ id: `tab-${index + 1}`, label: `Go to Tab #${index + 1}`, keywords: tabTitle(key), run: () => { void activateTab(key); } })),
      ] : []),
    ];
  }

  function showCommandPalette(vim?: VimPalettePrompt) {
    if (palette || !loaded || quitting || switchingWorkspace || vaultChanging || browsing || nativeMenuOpen) return false;
    paletteTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    palette = { commands: appCommands(), vim };
    return true;
  }

  function dismissCommandPalette(submittingEx = false) {
    const vim = palette?.vim;
    palette = undefined;
    const trigger = paletteTrigger;
    paletteTrigger = undefined;
    return tick().then(() => {
      if (!submittingEx) vim?.cancel();
      if (trigger?.isConnected) trigger.focus(); else editor?.focus();
    });
  }

  async function chooseCommand(command: AppCommand) {
    if (!palette) return;
    const previous = paletteTrigger?.closest<HTMLDialogElement>('dialog[open]');
    await dismissCommandPalette(command.id.startsWith('vim:'));
    // Escape returns to the previous dialog. Running an action dismisses it via
    // its usual cancel path rather than silently bypassing any busy guard.
    if (previous?.isConnected && previous.open) {
      if (previous.dispatchEvent(new Event('cancel', { cancelable: true }))) previous.close();
      await tick();
      if (previous.isConnected && previous.open) return;
    }
    if (!quitting && !switchingWorkspace && !vaultChanging) command.run();
  }

  function showNavigator(mode: NavigatorMode, view: EditorView) {
    noteNavigator = { mode, id: active, text: view.state.sliceDoc() };
  }

  function dismissNavigator() {
    noteNavigator = undefined;
    const view = editor;
    void tick().then(() => { if (view === editor && !document.querySelector('dialog[open]')) view?.focus(); });
  }

  async function readNavigatorNote(id: string) {
    return sessions.get(id)?.text ?? (await desktop.read(id)).text;
  }

  function editAliases() {
    if (!editor || editor.state.readOnly) return;
    const properties = readProperties(editor.state.doc.sliceString(0, 64_001));
    const initial = properties.rows.find(row => row.name.toLowerCase() === 'aliases');
    if (properties.error || (initial && (!initial.editable || (initial.value !== null && !Array.isArray(initial.value))))) {
      error = properties.error ?? 'This aliases property must be edited in Source.';
      return;
    }
    if (!live) switchLive(true, false);
    startPropertyDraft(editor, 'alias');
  }

  function configureVimPrompt() {
    removeVimPrompt?.();
    const cm = editor && getCM(editor);
    removeVimPrompt = cm ? bindVimPrompt(cm, appCommands, () => { if (active) void flush(active); }, (all, discard) => {
      if (all) void quitAfterSaving(discard);
      else if (activeTab) void closeTab(activeTab, discard);
    }, showCommandPalette) : undefined;
  }

  function toggleVim() {
    modal = !modal;
    if (editor) configureView(editor);
    configureVimPrompt();
    persistLayout();
    if (!galleryVisible && !settingsOpen) editor?.focus();
  }

  async function createNote(inCurrentTab: boolean = false) {
    if (!loaded || quitting || creatingNote || switchingWorkspace) return;
    if (workspaceInfo.kind === 'none') await openWorkspace();
    if (workspaceInfo.kind === 'none' || quitting || !loaded) return;
    creatingNote = true;
    const tab = inCurrentTab === true ? activeTab : undefined;
    try {
      const note = await desktop.createNote(null, undefined, undefined, defaultNoteFolder(galleryVisible ? undefined : activePath));
      replaceSummary(note.summary);
      if (!quitting) {
        expanded.Workspace = true;
        await openNote(note.summary.id, undefined, true, { created: note, tab: tab && tabs.includes(tab) ? tab : undefined });
      }
    } catch (e) { error = `Could not create a note: ${e}`; }
    finally { creatingNote = false; }
  }

  // Boards aren't notes, so their links resolve from a path rather than an ID.
  const boardSource = 'whiteboard';

  function boardFile(board: BoardSession, target: string, wiki = true) {
    return resolveAttachment(target, board.location, wiki)?.id ?? resolveWiki(target, boardSource, board.location);
  }

  function boardEmbeds(board: BoardSession): BoardEmbeds {
    const resolve = (target: string, source: string) => source === boardSource ? boardFile(board, target) : previewLinks(target, source);
    const embedded = (source: string) => {
      const link = embedTarget(source);
      return { link, file: link && !link.remote ? card(boardFile(board, link.target, link.wiki) ?? '') : undefined };
    };
    const follow = (target: string, heading?: string, relative?: boolean, inNewTab?: boolean) => {
      const id = boardFile(board, target, !relative);
      if (id) navigateLinkedNote(id, heading, inNewTab);
      else message = `No unique vault file found for “${target}”.`;
    };
    return {
      stamp: source => {
        const { link, file } = embedded(source);
        if (link) return file ? `${file.id}:${file.modifiedMs}` : '';
        // A Markdown block changes with everything it links to.
        const files: string[] = [];
        changeLinks(source, (target, wiki) => {
          const file = card(boardFile(board, target, wiki) ?? '');
          files.push(file ? `${file.id}:${file.modifiedMs}` : '');
          return undefined;
        });
        return files.join('\n');
      },
      follow: (link, inNewTab) => {
        if ('web' in link) void desktop.openWeb(link.web).catch(reason => { error = String(reason); });
        else if ('tag' in link) searchForTag(link.tag);
        else follow(link.note, link.heading, link.relative, inNewTab);
      },
      missing: link => 'note' in link && !!link.note && !boardFile(board, link.note, !link.relative),
      copy: text => writeClipboard(text).catch(reason => { error = String(reason); }),
      clipboard: () => (isTauri() ? desktop.readText() : navigator.clipboard.readText()).catch(() => ''),
      open: source => {
        const { link } = embedded(source);
        if (link?.remote) void desktop.openWeb(link.target).catch(reason => { error = String(reason); });
        else if (link) follow(link.target, link.part, !link.wiki, true);
      },
      state: source => {
        const { link, file } = embedded(source);
        let doc = source;
        // Files without a preview become a link. Notes embed with Markdown syntax too.
        if (link && file?.attachment && (file.generic || isWorkbook(file.path))) doc = wikiText(file.id);
        else if (link && file && !file.attachment && !link.wiki) {
          doc = `![[${file.id}${link.part ? `#${link.part}` : ''}|${link.label.replace(/[\[\]|]/g, '') || file.title.replace(/[\[\]|]/g, '')}]]`;
        }
        return newEditorState(doc, { anchor: 0, head: 0 }, true, false, {
          readOnly: true, onUpdate() {}, follow, searchTag: searchForTag,
          openWeb: url => { void desktop.openWeb(url).catch(reason => { error = String(reason); }); },
          wiki: { resolve, source: boardSource },
          query: query => {
            const drafts = searchDrafts();
            return embeddedQuery(query, term => desktop.search(term, drafts));
          },
          loadImage: async (path, wiki) => {
            const file = resolveAttachment(path, board.location, wiki);
            if (!file?.path) throw new Error('This attachment was not found inside the vault.');
            return readGalleryAttachment(file.path);
          },
          embeds: {
            read: async id => {
              const text = await readGalleryPreview(id);
              const path = card(id)?.path ?? '';
              const format = textFormat(path);
              if (!format || format === 'markdown') return text;
              // Show other text files as they are, in a fence longer than any inside.
              const fence = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(([run]) => run.length + 1)));
              return `${fence}${/\.([a-z\d]+)$/i.exec(path)?.[1] ?? ''}\n${text.replace(/\r?\n$/, '')}\n${fence}`;
            },
            follow: (source, target, heading, inNewTab, relative) => source === boardSource ? follow(target, heading, relative, inNewTab)
              : followLink(target, heading, source, inNewTab, relative),
            image: readVaultImage,
          },
        });
      },
    };
  }

  function boardCompletion(board: BoardSession) {
    return caretCompletionSource(async ({ kind, query }) => {
      const workspace = workspaceInfo;
      if (kind === 'tag') {
        // Boards aren't indexed, so there is no draft to leave out.
        const tags = await completionTags(boardSource, '');
        return workspaceInfo === workspace ? caretTagChoices(tags, query) : [];
      }
      await loadAliasCatalog();
      if (workspaceInfo !== workspace) return [];
      return caretNoteChoices(kind, query, {
        notes: summaries.filter(note => note.id !== active), recent, aliases: knownAliases, source: boardSource,
        vaultPath, resolve: target => boardFile(board, target), fallback: note => wikiText(note.id),
      });
    });
  }

  function embedMarkup(note: NoteSummary) {
    const path = vaultPath(note);
    return note.attachment && path && !note.generic ? attachmentMarkup(path) : `!${wikiText(note.id)}`;
  }

  function addToBoard(board: BoardSession, at: { x: number; y: number }, markup: string[]) {
    if (markup.length) board.add({ id: crypto.randomUUID(), type: 'text', color: 'ink', size: 20, ...at, text: markup.join('\n') });
  }

  /** Copy items so that their links still work on a board at another path. */
  function rebaseItems(items: readonly BoardItem[], from: string, to: string) {
    return rebaseLinks(items, from, to, (target, wiki, location) =>
      vaultPath(card(resolveAttachment(target, location, wiki)?.id ?? resolveWiki(target, boardSource, location) ?? '')));
  }

  async function insertTemplate(board: BoardSession, template: NoteSummary, at: Point) {
    const path = vaultPath(template);
    if (!path || workspaceInfo.kind !== 'folder') return;
    try {
      // A template open in another tab may have changes that aren't saved yet.
      const open = [...fileSessions.values()].find((session): session is BoardSession => session instanceof BoardSession && session.path === path);
      const bytes = open ? undefined : (await desktop.readEditable(workspaceInfo.root, path)).bytes;
      const items = open ? open.items.filter(item => !isBlank(item)) : readBoard(bytes!);
      if (activeBoard !== board || galleryVisible || !boardViewer) return;
      if (!items) error = `“${template.title}” is not an editable whiteboard.`;
      else if (!items.length) message = `The template “${template.title}” is empty.`;
      else boardViewer.insertItems(rebaseItems(items, path, board.location), open?.previews ?? readPreviews(bytes!), at);
    } catch (reason) { error = `Could not insert the template: ${reason}`; }
  }

  /** Ask for a name, then save a copy of the open board, or of some of its items, in the templates folder. */
  function requestTemplate(selection?: ReadonlySet<string>) {
    const board = activeBoard;
    if (!board || galleryVisible || templateDraft || workspaceInfo.kind !== 'folder' || switchingWorkspace || vaultChanging || quitting) return;
    const items = board.items.filter(item => !isBlank(item) && (!selection || selection.has(item.id)));
    if (!items.length) { message = 'Add something to this whiteboard before saving it as a template.'; return; }
    if (picker) dismissPicker();
    const folder = templateFolder(fileLocations);
    templateDraft = { board, folder, name: freeTemplateName(`${shownName(board.path) || 'Untitled template'}${boardSuffix}`, summaries, folder),
      items: copyItems(items, new Set(items.map(item => item.id)), 0, 0), selection: selection && items.length };
  }

  async function saveTemplate(name: string): Promise<string | undefined> {
    const draft = templateDraft;
    if (!draft || workspaceInfo.kind !== 'folder') return;
    const { board, folder } = draft, { root } = workspaceInfo;
    if (templateExists(name, summaries, folder)) return 'A template with this name already exists.';
    try {
      const bytes = board.encode(rebaseItems(draft.items, board.location, joinPath(folder, name)));
      const path = await desktop.importAttachment(root, name, new File([bytes as Uint8Array<ArrayBuffer>], name), folder);
      if (workspaceInfo.kind !== 'folder' || workspaceInfo.root !== root) return;
      dismissTemplate();
      message = `Saved the template “${shownName(path)}” in ${folder}.`;
      await refreshCatalog();
    } catch (reason) { return String(reason instanceof Error ? reason.message : reason); }
  }

  function dismissTemplate() {
    if (!templateDraft) return;
    templateDraft = undefined;
    void tick().then(() => { if (activeBoard && !galleryVisible) boardViewer?.focus(); });
  }

  async function createBoardFromTemplate() {
    const before = activeBoard;
    await createBoard();
    await tick();
    if (activeBoard && activeBoard !== before) void showPicker('template');
  }

  /** The whiteboard under an event, ready to receive files. */
  function boardAt(target: EventTarget | null) {
    return activeBoard && boardViewer && !galleryVisible && !switchingWorkspace && !vaultChanging && !quitting &&
      target instanceof Element && target.closest('.board') ? activeBoard : undefined;
  }

  async function addBoardAttachments(board: BoardSession, client: { clientX: number; clientY: number } | undefined, load: (root: string, folder: string) => Promise<ImportedAttachments>) {
    if (workspaceInfo.kind !== 'folder' || !boardViewer) return;
    const { root } = workspaceInfo;
    const at = boardViewer.insertionPoint(client);
    try {
      const { paths, errors } = await load(root, destinationFolder(fileLocations.attachments, board.location));
      if (paths.length) {
        await refreshCatalog();
        addToBoard(board, at, [...new Set(paths)].map(attachmentMarkup));
      }
      if (errors.length) error = errors.join(' ');
    } catch (reason) { error = String(reason); }
    if (activeBoard === board) boardViewer?.focus();
  }

  /** Open a blank whiteboard. Its file is created by the first stroke or character. */
  async function createBoard() {
    if (!loaded || quitting || switchingWorkspace || vaultChanging) return;
    if (workspaceInfo.kind === 'none') await openWorkspace();
    if (workspaceInfo.kind !== 'folder') {
      if (workspaceInfo.kind === 'preview') message = 'Open a folder as a vault to use whiteboards.';
      return;
    }
    const { root } = workspaceInfo;
    const draft = `board-draft:${++boardSerial}`;
    const session: BoardSession = new BoardSession(root, '', 0, '', [], {
      folder: defaultNoteFolder(galleryVisible ? undefined : activePath) ?? '',
      created: path => {
        if (workspaceInfo.kind !== 'folder' || workspaceInfo.root !== root || fileSessions.get(draft) !== session) return;
        const id = `attachment:${path}`, now = Date.now();
        ++catalogOrdinal; // A scan already under way may have missed this file.
        replaceSummary({ id, title: shownName(path), path, group: 'Workspace', attachment: true, modifiedMs: now, createdMs: now });
        remapVaultEntries(new Map([[draft, id]]));
        persistLayout();
      },
    });
    fileSessions.set(draft, session);
    await openNote(draft);
  }

  async function duplicateCurrentNote(view: EditorView, path: string) {
    if (editor !== view || activePath !== path || creatingNote || vaultChanging || switchingWorkspace || quitting) return;
    const parent = parentPath(path);
    const basename = baseName(path);
    const extension = /\.(?:md|markdown)$/i.exec(basename)?.[0] ?? '.md';
    const stem = basename.slice(0, basename.length - extension.length);
    const used = new Set([...summaries.map(file => vaultPath(file)), ...vaultFolders].map(path => path?.toLowerCase()));
    let name = `${stem} copy${extension}`;
    for (let n = 2; used.has(joinPath(parent, name).toLowerCase()); n++) name = `${stem} copy ${n}${extension}`;
    creatingNote = true;
    try {
      const copy = await desktop.createNote(view.state.sliceDoc(), parent, name);
      replaceSummary(copy.summary);
      if (!quitting) await openNote(copy.summary.id, undefined, true, { created: copy, tab: nextTabKey() });
    } catch (reason) { error = `Could not duplicate the note: ${reason}`; }
    finally { creatingNote = false; }
  }

  function restoreTabs(layout: Layout) {
    if (Array.isArray(layout.tabViews)) {
      const activities = new Map<string, unknown>();
      for (const record of layout.tabViews) {
        if (!record || typeof record.key !== 'string' || !record.key || tabs.includes(record.key) || !record.view) continue;
        const { key, view } = record;
        let location: ViewLocation;
        if (typeof view.galleryPath === 'string' && workspaceInfo.kind === 'folder') {
          location = { galleryPath: nearestGalleryPath(view.galleryPath), scroll: Number.isFinite(view.scroll) && view.scroll >= 0 ? view.scroll : undefined };
        } else if (typeof view.searchQuery === 'string') {
          location = { searchQuery: view.searchQuery.slice(0, 500), scroll: Number.isFinite(view.scroll) && view.scroll >= 0 ? view.scroll : undefined };
        } else if (typeof view.id === 'string' && viewExists({ id: view.id })) {
          const resume = view.resume;
          location = { id: view.id, heading: typeof view.heading === 'string' ? view.heading : undefined,
            resume: resume && Number.isInteger(resume.anchor) && resume.anchor >= 0 && Number.isInteger(resume.head) && resume.head >= 0
              && Number.isFinite(resume.scroll) && resume.scroll >= 0 ? { anchor: resume.anchor, head: resume.head, scroll: resume.scroll } : undefined };
        } else continue;
        addTab(key);
        if (!('id' in location && !location.id)) tabHistories.set(key, visitView(emptyViewHistory, location));
        activities.set(key, record.activity);
      }
      for (const [tab, activity] of restoreTabActivity(tabs, Object.fromEntries(activities), Date.now())) tabActivity.set(tab, activity);
      return layout.activeTab;
    }
    const ids = [...new Set(layout.tabs)].filter(id => viewExists({ id }));
    const activities = restoreTabActivity(ids, layout.tabActivity, Date.now());
    let preferred: string | undefined;
    for (const id of ids) {
      const tab = nextTabKey();
      addTab(tab);
      if (id) tabHistories.set(tab, visitView(emptyViewHistory, { id }));
      const activity = activities.get(id);
      if (activity) tabActivity.set(tab, activity);
      if (layout.active === id) preferred = tab;
    }
    return preferred;
  }

  async function loadWorkspace(info: WorkspaceInfo, isCurrent = () => true) {
    readyForFiles = false;
    loaded = false;
    ++openOrdinal;
    finishTabDrag();
    finishGalleryDrag();
    persistVaultExpanded();
    destroyEditor();
    clearTimeout(positionTimer);
    sessions.clear();
    fileSessions.clear();
    notePreviews.clear();
    attachmentPreviews.clear();
    workspaceInfo = info;
    tabHistories.clear();
    activeTab = undefined;
    catalogAliases = new Map();
    draftAliases = new Map();
    aliasCatalogFor = undefined;
    aliasMentionTarget = undefined;
    active = '';
    tabs = [];
    tabActivity.clear();
    summaries = [];
    vaultFolders = [];
    vaultExpanded = new Set();
    ++catalogOrdinal;
    error = '';
    closeProblem = undefined;
    message = '';
    status = '';
    layoutKey = info.kind === 'folder' ? `${key}.vault:${info.root}` : info.kind === 'preview' ? key : `${key}.local-files`;
    fileLocations = readFileLocations(layoutKey);
    ++aiGeneration;
    aiSettings = readAiSettings(layoutKey);
    aiSessionKey = '';
    aiKeyChecking = false;
    aiSavedKey = rememberedAiKey(aiSettings);
    aiIssue = '';
    if (aiSettings.mode !== 'off') {
      if (aiSettings.provider === 'copilot') void resumeAiCopilot();
      else if (aiSavedKey) void checkAiKey();
    }
    const layout = readLayout(layoutKey);
    try { snippetSource = localStorage.getItem(`${layoutKey}.html-snippet`) ?? ''; }
    catch { snippetSource = ''; }
    snippetDraft = snippetSource;
    snippetMessage = '';
    propertiesMode = 'visible';
    propertySchema = {};
    try {
      const saved = localStorage.getItem(`${layoutKey}.properties-mode`);
      if (saved === 'hidden' || saved === 'source') propertiesMode = saved;
      const schema: unknown = JSON.parse(localStorage.getItem(`${layoutKey}.property-types`) ?? '{}');
      if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
        propertySchema = Object.fromEntries(Object.entries(schema).slice(0, 2048).filter((entry): entry is [string, PropertyType] =>
          entry[0].length <= 128 && supportedPropertyTypes.includes(entry[1] as PropertyType)));
      }
    } catch { /* Per-workspace preferences are optional. */ }
    if (info.kind === 'folder') {
      try {
        const paths: unknown = JSON.parse(localStorage.getItem(`${layoutKey}.expanded`) ?? '[]');
        if (Array.isArray(paths)) vaultExpanded = new Set(paths.filter((path): path is string => typeof path === 'string'));
      } catch { /* Folder expansion is optional. */ }
    }
    positions = { ...layout.positions };
    recent = layout.recent;
    editorWidth = readEditorWidth(layout.editorWidth);
    editorFontSize = clampFontSize(layout.editorFontSize ?? defaultFontSize);
    spellcheck = layout.spellcheck === true;
    readableWidth = layout.readableWidth !== false;
    gallerySize = gallerySizePreset(layout.gallerySize).id;
    searchLayout = layout.searchLayout === 'gallery' ? 'gallery' : 'list';
    searchSort = readSearchSort(layout.searchSort);
    searchMatchCase = layout.searchMatchCase === true;
    closedTabs = [];
    noteNavigator = undefined;
    live = layout.live;
    modal = layout.modal;
    lineNumbers = layout.lineNumbers === true;
    rail = layout.rail;
    railView = layout.railView === 'tabs' || layout.railView === 'files' ? layout.railView : info.kind === 'folder' ? 'files' : 'tabs';
    fileTreeSort = readVaultSort(layout.fileTreeSort);
    gallerySort = readVaultSort(layout.gallerySort);
    railWidth = clampRail(layout.railWidth);
    try {
      const catalog = info.kind === 'folder' ? await desktop.vaultCatalog() : { notes: await desktop.list(), folders: [] };
      if (!isCurrent()) return;
      const notes = catalogFiles(catalog);
      summaries = notes;
      vaultFolders = catalog.folders;
      const preferred = restoreTabs(layout);
      pruneTabs(new Set(preferred ? [preferred] : []));
      const tab = preferred && tabs.includes(preferred) ? preferred : tabs[0];
      if (tab) await activateTab(tab, false);
      if (isCurrent()) persistLayout();
    } catch (e) {
      if (isCurrent()) error = `Could not list notes: ${e}`;
    } finally {
      if (isCurrent()) { loaded = true; readyForFiles = true; }
    }
  }

  async function openWorkspace(preview = false, downloadedRoot?: string, knownRoot?: string) {
    if (!loaded || switchingWorkspace || browsing || quitting || creatingNote || vaultAction || vaultChanging || closingTabs.size) {
      if (downloadedRoot) throw new SyncOnboardingError('The workspace is busy. Try opening the downloaded vault again.');
      return;
    }
    const trigger = document.activeElement;
    switchingWorkspace = true;
    if (picker) dismissPicker();
    if (filesVisible) closeFiles();
    if (noteMenu) dismissNoteMenu();
    if (settingsOpen && !downloadedRoot) dismissSettings();
    tagsOpen = false;
    noteNavigator = undefined;
    attachmentPicker = undefined;
    finishAttachmentNames(null);
    templateDraft = undefined;
    readyForFiles = false;
    try {
      await tick();
      rememberPosition();
      persistLayout();
      if ((await Promise.all(bufferIds().map(flush))).includes(false)) {
        if (downloadedRoot) throw new SyncOnboardingError('Save pending edits before opening another vault.');
        error = 'Save pending edits before opening another vault.';
        return;
      }
      const selected = await (downloadedRoot ? syncNative.openEnrolled(downloadedRoot) : knownRoot ? desktop.openKnownWorkspace(knownRoot) : preview ? desktop.previewWorkspace() : desktop.chooseWorkspace());
      if (downloadedRoot && settingsOpen) dismissSettings();
      if (!selected || (selected.kind === workspaceInfo.kind && (selected.kind !== 'folder' || (workspaceInfo.kind === 'folder' && selected.root === workspaceInfo.root)))) return;
      await loadWorkspace(selected);
      persistLayout();
      await recoverLegacyDraft();
    } catch (e) {
      if (downloadedRoot && settingsOpen) throw e;
      error = `Could not open the vault: ${e}`;
    } finally {
      switchingWorkspace = false;
      readyForFiles = true;
      await tick();
      if (editor) editor.focus();
      else if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
      else focusLauncher();
      await receiveFiles();
    }
  }

  function vaultFilesChanged(root: string) {
    if (!watchingVault || workspaceInfo.kind !== 'folder' || workspaceInfo.root !== root || vaultRefreshTimer !== undefined) return;
    vaultRefreshTimer = setTimeout(() => {
      vaultRefreshTimer = undefined;
      if (workspaceInfo.kind !== 'folder' || workspaceInfo.root !== root) return;
      if (!loaded || switchingWorkspace || vaultChanging || openingNote || quitting || vaultRefreshInFlight) {
        vaultFilesChanged(root);
        return;
      }
      vaultRefreshInFlight = true;
      syncRefreshKey++;
      const started = performance.now();
      void refreshCatalog(true).finally(() => {
        vaultRefreshInFlight = false;
        // Under constant changes, spend at most about a fifth of the time scanning.
        const finished = performance.now();
        nextVaultRefresh = finished + Math.min(10_000, (finished - started) * 4);
      });
    }, Math.max(75, nextVaultRefresh - performance.now()));
  }

  function protectedSyncPaths() {
    return summaries.flatMap(file => {
      const path = vaultPath(file);
      if (!path) return [];
      const note = sessions.get(file.id);
      const book = fileSessions.get(file.id);
      return note && (note.pending || note.text !== note.saved) || book?.dirty || book?.saving ? [path] : [];
    });
  }

  function reconcileExternalChanges(previous: NoteSummary[]) {
    const current = new Map(summaries.map(file => [file.id, file]));
    const removed = new Map<string, undefined>();
    let reload = false;
    aliasCatalogFor = undefined;
    for (const file of previous) {
      if (!vaultPath(file)) continue;
      const next = current.get(file.id);
      const session = sessions.get(file.id);
      // A revision check still protects dirty buffers on save. Never replace
      // or close one just because its file changed or went away on disk.
      const workbook = fileSessions.get(file.id);
      if (workbook?.dirty || workbook?.saving || session && (session.pending || session.text !== session.saved)) {
        if (!next && active === file.id) error = 'This file moved or was deleted outside Writeback. Your unsaved edits are still open.';
        continue;
      }
      if (next && file.modifiedMs !== next.modifiedMs && workbook instanceof BoardSession) void workbook.refresh();
      if (!next) removed.set(file.id, undefined);
      else if (session && file.modifiedMs !== next.modifiedMs) {
        if (active === file.id) reload = true;
        else sessions.delete(file.id); // Read the new revision when this tab is next shown.
      }
    }
    const activeRemoved = removed.has(active);
    remapVaultEntries(removed);
    if (activeRemoved && tabs[0]) void activateTab(tabs[0], false);
    else if (reload && activeTab) void openNote(active, undefined, false, { reload: true, tab: activeTab });
    if (removed.size) persistLayout();
  }

  async function refreshCatalog(external = false) {
    if (workspaceInfo.kind !== 'folder' || !loaded || switchingWorkspace || vaultChanging) return;
    const current = workspaceInfo;
    const ordinal = ++catalogOrdinal;
    try {
      const catalog = await desktop.vaultCatalog();
      if (workspaceInfo !== current) return;
      if (external && (switchingWorkspace || vaultChanging || openingNote || quitting || ordinal !== catalogOrdinal)) {
        vaultFilesChanged(current.root);
        return;
      }
      if (!switchingWorkspace && ordinal === catalogOrdinal) {
        const previous = summaries;
        summaries = reuseFiles(previous, catalogFiles(catalog));
        const { folders } = catalog;
        if (folders.length !== vaultFolders.length || folders.some((folder, i) => folder !== vaultFolders[i])) vaultFolders = folders;
        if (external) reconcileExternalChanges(previous);
        if (activeTab && galleryVisible) {
          const nearest = nearestGalleryPath(galleryPath);
          if (nearest !== galleryPath) await showGallery(nearest, activeTab, viewHistory.index, false);
        }
      }
    } catch (e) {
      if (workspaceInfo === current && !switchingWorkspace && ordinal === catalogOrdinal) error = `Could not refresh the vault: ${e}`;
    }
  }

  function setVaultExpanded(paths: Set<string>) {
    vaultExpanded = paths;
    clearTimeout(expandedTimer);
    expandedTimer = setTimeout(persistVaultExpanded, 120);
  }

  function persistVaultExpanded() {
    if (expandedTimer === undefined) return;
    clearTimeout(expandedTimer);
    expandedTimer = undefined;
    try { localStorage.setItem(`${layoutKey}.expanded`, JSON.stringify([...vaultExpanded])); }
    catch { /* Optional view state. */ }
  }

  function toggleVaultFolder(path: string) {
    const paths = new Set(vaultExpanded);
    if (!paths.delete(path)) paths.add(path);
    setVaultExpanded(paths);
  }

  function revealInTree(path?: string) {
    if (!path) return;
    const parents = ancestors(path);
    if (parents.some(parent => !vaultExpanded.has(parent))) setVaultExpanded(new Set([...vaultExpanded, ...parents]));
  }

  function isAttachmentPath(path: string) { return summaries.some(file => file.path === path && file.attachment); }

  function renameActiveNote() {
    const path = vaultPath(card(active));
    if (!path || vaultAction || picker || settingsOpen || aliasMentionTarget || noteMenu || tagsOpen || filesVisible || attachmentPicker) return false;
    void requestVaultAction({ kind: 'rename', path, entry: 'note' });
    return true;
  }

  async function requestVaultAction(action: VaultTreeAction) {
    if (workspaceInfo.kind !== 'folder' || vaultAction || !loaded || vaultChanging || switchingWorkspace || quitting || creatingNote || closingTabs.size) return;
    if ('items' in action) {
      const items = topLevelTargets(action.items);
      if (!items.length) return;
      action = { ...action, items };
    }
    vaultTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    vaultInput = action.kind === 'rename' ? baseName(action.path) : '';
    if (action.kind === 'rename' && action.entry === 'note') {
      vaultInput = isAttachmentPath(action.path) || isSourceFile(action.path) ? attachmentNameParts(vaultInput).stem : vaultInput.replace(/\.(?:md|markdown)$/i, '');
    }
    updateRenameLinks = true;
    vaultDestination = action.kind === 'move' ? action.parent ?? parentPath(action.path) : action.kind === 'move-many' ? action.parent ?? '' : '';
    vaultProblem = '';
    vaultAction = action;
    await tick();
    vaultDialog?.showModal();
    if (action.kind === 'rename') vaultDialog?.querySelector('input')?.select();
    if ((action.kind === 'move' || action.kind === 'move-many') && action.parent !== undefined) void applyVaultAction();
  }

  function dismissVaultAction() {
    if (vaultChanging) return;
    vaultDialog?.close();
    vaultAction = undefined;
    vaultTrigger?.focus();
    vaultTrigger = undefined;
  }

  function remapVaultEntries(mapping: Map<string, string | undefined>) {
    if (!mapping.size) return;
    const map = (id: string) => mapping.has(id) ? mapping.get(id) : id;
    tabs = tabs.filter(tab => {
      const id = tabNote(tab);
      if (id && map(id) === undefined) {
        if (tab === activeTab) { ++openOrdinal; destroyEditor(); activeTab = undefined; }
        tabHistories.delete(tab);
        tabActivity.delete(tab);
        return false;
      }
      const history = historyFor(tab);
      if (history.entries.length) tabHistories.set(tab, remapViewHistory(history, entry => {
        if (!('id' in entry)) return entry;
        const id = map(entry.id);
        return id === undefined ? undefined : id === entry.id ? entry : { ...entry, id };
      }));
      return true;
    });
    const remapAliases = (entries: AliasMap) => new Map([...entries].flatMap(([id, aliases]) => {
      const next = map(id);
      return next === undefined ? [] : [[next, aliases] as const];
    }));
    catalogAliases = remapAliases(catalogAliases);
    draftAliases = remapAliases(draftAliases);
    aliasCatalogFor = undefined;
    for (const [old, next] of mapping) {
      if (old === next) continue;
      const session = sessions.get(old);
      if (session) {
        clearTimeout(session.timer);
        sessions.delete(old);
        if (next !== undefined) {
          session.identity.id = next;
          session.path = vaultPath(card(next));
          sessions.set(next, session);
        }
      }
      const workbook = fileSessions.get(old);
      if (workbook) {
        fileSessions.delete(old);
        const path = next && vaultPath(card(next));
        if (next && path) { workbook.path = path; fileSessions.set(next, workbook); }
      }
      if (next !== undefined && positions[old]) positions[next] = positions[old];
      delete positions[old];
    }
    recent = recent.map(map).filter((id): id is string => id !== undefined);
    active = map(active) ?? '';
    if (!active) status = '';
    revealInTree(vaultPath(card(active)));
  }

  function affectedVaultPaths() {
    const affected = vaultPaths(summaries);
    // Keep stale buffers in the preflight even if their disk paths have vanished.
    for (const [id, session] of sessions) if (session.path) affected.set(id, session.path);
    for (const [id, workbook] of fileSessions) if (workbook.path) affected.set(id, workbook.path);
    return affected;
  }

  async function saveBeforeVaultChange(affected: Map<string, string>, paths: string[], updateLinks = false) {
    for (const [id, previous] of affected) {
      if (!updateLinks && !paths.some(path => containsPath(path, previous))) continue;
      if (fileSessions.has(id) && !await flush(id)) throw new Error(`Save pending edits in “${previous}” before changing the vault.`);
      while (sessions.has(id)) {
        if (!await flush(id)) throw new Error(`Save pending edits in “${previous}” before changing the vault.`);
        const session = sessions.get(id);
        if (!session || session.text === session.saved) break;
      }
    }
  }

  function reconcileVaultChange(catalog: VaultCatalog, affected: Map<string, string>, { path, entry }: VaultTarget, destination?: string) {
    const files = catalogFiles(catalog);
    const mapping = relocatedPaths(affected, files, path, destination);
    summaries = files;
    vaultFolders = catalog.folders;
    if (entry === 'folder') {
      // Keep every tab displaying a deleted folder at its surviving parent.
      for (const tab of tabs) {
        const history = historyFor(tab);
        if (!history.entries.length) continue;
        const current = history.entries[history.index];
        tabHistories.set(tab, remapViewHistory(history, location => {
          if (!('galleryPath' in location) || !containsPath(path, location.galleryPath)) return location;
          if (destination !== undefined) return { ...location, galleryPath: destination + location.galleryPath.slice(path.length) };
          return location === current ? { galleryPath: nearestGalleryPath(parentPath(path)) } : undefined;
        }));
      }
    }
    const nextExpanded = [...vaultExpanded].flatMap(folder => entry !== 'folder' || !containsPath(path, folder)
      ? [folder] : destination === undefined ? [] : [destination + folder.slice(path.length)]);
    setVaultExpanded(new Set([...nextExpanded, ...(destination ? ancestors(destination) : [])]));
    remapVaultEntries(mapping);
  }

  /** Point the undo history of open boards at a renamed file. Call before the catalog changes, then run what it returns. */
  function boardRelinker(path: string, destination: string | undefined) {
    const files = resolveAttachment, notes = resolveWiki;
    const boards = [...fileSessions.values()].flatMap(session => session instanceof BoardSession ? [{ session, from: session.location }] : []);
    const known = new Map(summaries.map(file => [file.id, vaultPath(file)]));
    return () => {
      if (destination === undefined) return;
      for (const { session, from } of boards) session.relink((target, wiki) => {
        const id = files(target, from, wiki)?.id ?? notes(target, boardSource, from);
        if (!id || known.get(id) !== path) return;
        const now = (target: string) => vaultPath(card(boardFile(session, target, wiki) ?? ''));
        if (now(target) === destination) return;
        const bare = /\.(?:md|markdown)$/i.test(target) ? destination : destination.replace(/\.(?:md|markdown)$/i, '');
        return [baseName(bare), bare, `/${bare}`, `/${destination}`].find(choice => !(wiki && /[#\[\]|]/.test(choice)) && now(choice) === destination);
      });
    };
  }

  /** Renaming a file also rewrites links on boards. Pick up their new contents before anything is typed. */
  async function refreshBoards() {
    await Promise.all([...fileSessions.values()].map(session => session instanceof BoardSession ? session.refresh() : undefined));
  }

  function applyVaultLinkUpdates(catalog: VaultCatalog) {
    let stale = 0;
    for (const update of catalog.linkUpdates ?? []) {
      const session = sessions.get(update.id);
      if (!session) continue;
      if (session.revision !== update.previous || session.text !== session.saved) { stale++; continue; }
      const transaction = session.state.update({ changes: update.changes, userEvent: 'input.rename-links', annotations: isolateHistory.of('full') });
      if (!transaction.docChanged) continue;
      session.saved = session.text = transaction.state.sliceDoc();
      session.revision = update.revision;
      clearTimeout(session.timer);
      if (editor && active === update.id) editor.dispatch(transaction);
      else session.state = transaction.state;
      editor?.dispatch({ effects: refreshEmbeddedNote.of(update.id) });
    }
    return (catalog.linkWarnings ?? 0) + stale;
  }

  function archiveFolder() {
    return destinationFolder({ mode: 'specified', path: fileLocations.archiveFolder });
  }

  function canQuickArchive(path: string) {
    const folder = archiveFolder();
    return workspaceInfo.kind === 'folder' && (!folder || folder !== parentPath(path));
  }

  async function quickArchive(path: string, tab = activeTab) {
    if (!loaded || workspaceInfo.kind !== 'folder' || switchingWorkspace || vaultChanging || quitting || openingNote) return;
    const parent = archiveFolder();
    if (!parent) {
      await showSettings('files');
      await tick();
      settings?.querySelector<HTMLInputElement>('#settings-archive-folder')?.focus();
      return;
    }
    if (parent === parentPath(path)) return;
    const root = workspaceInfo.root;
    const advance = tab === activeTab && !galleryVisible && activePath === path;
    const sort = fileTreeSort;
    const destination = joinPath(parent, baseName(path));
    vaultChanging = true;
    ++catalogOrdinal;
    let next: NoteSummary | undefined;
    let notice = '';
    try {
      const affected = affectedVaultPaths();
      // Take the order before saving, which could change the current file's mtime.
      const before = catalogFiles(await desktop.vaultCatalog());
      if (!before.some(note => note.path === path && note.group === 'Workspace')) throw new Error('The source file is no longer in this vault.');
      const candidates = advance ? archiveSuccessors(before, path, sort) : [];
      await saveBeforeVaultChange(affected, [path], true);
      if (quitting) return;
      const catalog = await desktop.changeVault({ kind: 'archive', root, path, parent });
      const relink = boardRelinker(path, destination);
      reconcileVaultChange(catalog, affected, { path, entry: 'note' }, destination);
      relink();
      const missed = applyVaultLinkUpdates(catalog);
        await refreshBoards();
      persistLayout();
      notice = `Archived to ${destination}${missed ? ` · ${missed} note(s) could not be updated or refreshed.` : ''}`;
      const byPath = new Map(summaries.filter(note => note.group === 'Workspace').map(note => [note.path, note]));
      for (const candidate of candidates) {
        const file = byPath.get(candidate);
        if (file && !file.generic) { next = file; break; }
      }
    } catch (reason) { error = `Could not archive this file. ${reason}`; }
    finally { vaultChanging = false; }
    if (!notice || quitting || switchingWorkspace) return;
    if (advance) {
      if (next) await openNote(next.id, undefined, true, { tab: tab ?? activeTab, replaceTab: true });
      else await showGallery(parentPath(path), tab ?? activeTab);
    } else if (galleryVisible) {
      await tick();
      if (galleryVisible && document.activeElement === document.body) focusGallery();
    }
    message = notice;
  }

  async function applyVaultBatch(action: Extract<VaultTreeAction, { items: VaultTarget[] }>, trash: TrashDestination) {
    const moving = action.kind === 'move-many';
    const parent = vaultDestination;
    const { items } = action;
    if (moving) {
      // Refresh before preflight so an existing destination or a duplicate
      // basename blocks the whole batch before the first move.
      const latest = await desktop.vaultCatalog();
      const occupied = new Set([...latest.folders, ...vaultPaths(catalogFiles(latest)).values()].map(path => path.toLowerCase()));
      const problem = batchMoveProblem(items, parent, occupied);
      if (problem) throw new Error(problem);
    }
    const pending = items.filter(item => !moving || parentPath(item.path) !== parent);
    await saveBeforeVaultChange(affectedVaultPaths(), pending.map(item => item.path));
    let completed = 0;
    try {
      for (const item of pending) {
        const { path, entry } = item;
        const affected = affectedVaultPaths();
        const catalog = await desktop.changeVault(moving
          ? { kind: 'relocate', path, parent, name: baseName(path), folder: entry === 'folder' }
          : { kind: 'remove', path, folder: entry === 'folder', destination: trash });
        reconcileVaultChange(catalog, affected, item, moving ? joinPath(parent, baseName(path)) : undefined);
        completed++;
      }
    } catch (reason) {
      if (!completed) throw reason;
      persistLayout();
      vaultAction = { ...action, items: pending.slice(completed) };
      throw new Error(`${completed} of ${pending.length} items were ${moving ? 'moved' : 'sent to Trash'}. Stopped at “${pending[completed].path}”. ${reason}`);
    }
    message = moving ? `Moved ${completed} ${completed === 1 ? 'item' : 'items'} to ${parent || workspaceName}`
      : `Moved ${completed} ${completed === 1 ? 'item' : 'items'} to ${trash === 'vault' ? '.trash' : 'system trash'}`;
  }

  function validBatchDestination(items: readonly VaultTarget[], parent: string) {
    return canMoveVaultItems(items, parent);
  }

  async function applyVaultAction() {
    const action = vaultAction;
    if (!action || vaultChanging || quitting || switchingWorkspace) return;
    const trash = fileLocations.trash;
    const name = vaultInput.trim();
    if ((action.kind === 'rename' || action.kind === 'new-folder') && !name) { vaultProblem = 'Enter a name.'; return; }
    if (action.kind === 'move' && !canMove(action.path, action.entry, vaultDestination)) { vaultProblem = 'Choose a different destination folder.'; return; }
    if (action.kind === 'move-many' && !validBatchDestination(action.items, vaultDestination)) { vaultProblem = 'Choose a different destination outside the selected folders.'; return; }
    const triggerTree = vaultTrigger?.closest('.vault-tree');
    const fromGallery = vaultTrigger && (vaultTrigger === galleryCrumb || galleryFrame?.contains(vaultTrigger));
    const batchFocus = action.kind === 'move-many' ? vaultDestination : action.kind === 'remove-many' ? parentPath(action.items[0].path) : undefined;
    vaultChanging = true;
    vaultProblem = '';
    ++catalogOrdinal;
    let created: Note | undefined;
    let succeeded = false;
    try {
      await tick();
      if (action.kind === 'new-note') {
        created = await desktop.createNote(null, action.parent, name ? noteName(name) : undefined);
        replaceSummary(created.summary);
      } else if (action.kind === 'new-folder') {
        const catalog = await desktop.changeVault({ kind: 'new-folder', parent: action.parent, name });
        summaries = catalogFiles(catalog);
        vaultFolders = catalog.folders;
        setVaultExpanded(new Set([...vaultExpanded, ...ancestors(joinPath(action.parent, name))]));
      } else if ('items' in action) {
        await applyVaultBatch(action, trash);
      } else if ('path' in action) {
        const { path, entry } = action;
        const affected = affectedVaultPaths();
        // Input is inert while IDs and native paths are being changed together.
        const updateLinks = action.kind === 'rename' && entry === 'note' && (isAttachmentPath(path) || updateRenameLinks);
        const parent = action.kind === 'move' ? vaultDestination : parentPath(path);
        let filename = baseName(path);
        if (action.kind === 'rename') {
          if (isAttachmentPath(path)) {
            const result = namedAttachment(name, filename);
            if ('error' in result) throw new Error(result.error);
            filename = result.name;
          } else if (entry === 'note' && isSourceFile(path)) {
            filename = sourceFilename(path, name);
          } else filename = entry === 'note' && !/\.(?:md|markdown)$/i.test(name) ? name + (path.match(/\.(?:md|markdown)$/i)?.[0] ?? '.md') : name;
        }
        await saveBeforeVaultChange(affected, [path], updateLinks);
        const destination = action.kind === 'remove' ? undefined : joinPath(parent, filename);
        const catalog = await desktop.changeVault(action.kind === 'remove'
          ? { kind: 'remove', path, folder: entry === 'folder', destination: trash }
          : { kind: 'relocate', path, parent, name: filename, folder: entry === 'folder', ...(updateLinks ? { updateLinks } : {}) });
        const relink = boardRelinker(path, updateLinks ? destination : undefined);
        reconcileVaultChange(catalog, affected, { path, entry }, destination);
        relink();
        const missed = applyVaultLinkUpdates(catalog);
        await refreshBoards();
        message = action.kind === 'remove' ? `Moved to ${trash === 'vault' ? catalog.recovery ?? '.trash' : 'system trash'}`
          : action.kind === 'rename' ? `Renamed to ${shownName(filename)}` : `Moved to ${destination}`;
        if (catalog.linkUpdates?.length) message += ` · Updated links in ${catalog.linkUpdates.length} note(s)`;
        if (missed) message += ` · ${missed} note(s) could not be updated or refreshed.`;
      }
      persistLayout();
      succeeded = true;
    } catch (reason) { vaultProblem = String(reason); }
    finally { vaultChanging = false; }
    if (succeeded) {
      dismissVaultAction();
      await tick();
      if (created) await openNote(created.summary.id, undefined, true, { created, tab: fromGallery && galleryVisible ? activeTab : undefined });
      else if (!(document.activeElement instanceof HTMLElement) || document.activeElement === document.body) {
        const rows = batchFocus !== undefined && triggerTree?.isConnected ? [...triggerTree.querySelectorAll<HTMLButtonElement>('[data-tree-path]')] : [];
        const row = rows.find(row => row.dataset.treePath === batchFocus) ?? rows[0];
        if (row) row.focus();
        else if (galleryVisible) focusGallery();
        else if (editor) editor.focus();
        else if (!active) focusLauncher();
      }
    }
  }

  async function recoverLegacyDraft() {
    if (workspaceInfo.kind !== 'preview') return;
    // Capture used localStorage for its unfinished draft; keep it only until
    // its original bytes are safely written to a regular note.
    const draftKey = 'writeback.capture.draft.1';
    let draft: string | null;
    try { draft = localStorage.getItem(draftKey); } catch { return; }
    if (!draft?.trim()) return;
    try {
      const note = await desktop.createNote(draft, undefined, undefined, defaultNoteFolder());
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

  function setRailView(view: RailView) {
    if (railView === view) return;
    finishTabDrag();
    railView = view;
    persistLayout();
  }

  function returnFromFileTree() {
    if (galleryVisible) focusGallery();
    else if (searchVisible) searchView?.focus(false);
    else if (editor) editor.focus();
    else focusLauncher();
  }

  function toggleFileTreeFocus() {
    if (document.activeElement?.closest('.vault-tree')) returnFromFileTree();
    else void focusFileTree(vaultPath(card(active)) ?? '');
  }

  async function focusFileTree(path: string) {
    if (!loaded || workspaceInfo.kind !== 'folder' || switchingWorkspace || vaultChanging || quitting) return;
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    drawer = false;
    focusMode = false;
    rail = true;
    railView = 'files';
    revealInTree(path);
    persistLayout();
    const info = workspaceInfo;
    await tick();
    if (!railDocked || railView !== 'files' || workspaceInfo !== info || switchingWorkspace) return;
    const rows = document.querySelectorAll<HTMLButtonElement>('#notes-sidebar .vault-tree [data-tree-path]');
    const row = [...rows].find(row => row.dataset.treePath === path) ?? rows[0];
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function trackPointer(event: PointerEvent) {
    if (resizing) { railWidth = clampRail(event.clientX); return; }
    if (rail || focusMode || picker || filesVisible || settingsOpen || noteMenu || nativeMenuOpen || tabDrag || event.pointerType !== 'mouse') return;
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
    if (activeBoard && boardViewer && !galleryVisible) { boardViewer.wheel(event); return; }
    if (editor && !galleryVisible) { scrollEditorHeader(editor, event); return; }
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || !event.cancelable) return;
    const scroller = (event.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>('[data-main-scroll]');
    if (!scroller) return;
    const mode = event.deltaMode;
    const unit = mode === 1 ? 16 : mode === 2 ? scroller.clientHeight : 1;
    event.preventDefault();
    scroller.scrollBy(event.deltaX * unit, event.deltaY * unit);
  }

  function showNoteMenu(event: MouseEvent | KeyboardEvent, id: string, heading?: string, tab?: string, open = navigateNote) {
    const file = card(id);
    const items: (MenuAction | null)[] = [
      { label: file?.generic ? 'Open in default app' : file?.attachment ? 'Open attachment' : 'Open note', run: () => tab ? void activateTab(tab) : open(id, heading) },
      ...(file?.generic ? [] : [{ label: 'Open in new tab', run: () => open(id, heading, true) }]),
    ];
    if (file?.group !== 'Files') items.push({ label: file?.attachment ? 'Copy link' : 'Copy wikilink', run: () => void copyNoteLink(id, heading) });
    if (file?.attachment && file.path) {
      const path = file.path;
      items.push({ label: 'Rename attachment…', run: () => void requestVaultAction({ kind: 'rename', path, entry: 'note' }) });
    }
    const path = vaultPath(file);
    if (path && canQuickArchive(path)) items.push({ label: 'Quick Archive', run: () => void quickArchive(path, tab) });
    const target = tab ?? tabWithNote(id);
    if (target) items.push(null, ...tabMenuActions(target));
    void showContextMenu(event, items);
  }

  function tabMenuActions(tab: string): MenuAction[] {
    return [
      { label: tabActivity.get(tab)?.pinned ? 'Unpin tab' : 'Pin tab', run: () => toggleTabPin(tab) },
      { label: 'Close tab', run: () => void closeTab(tab) },
    ];
  }

  function showTabMenu(event: MouseEvent | KeyboardEvent, tab: string) {
    const id = tabNote(tab);
    if (id) showNoteMenu(event, id, undefined, tab);
    else void showContextMenu(event, tabMenuActions(tab));
  }

  function vaultChangeItem(label: string, action: VaultTreeAction, danger = false): MenuAction {
    return { label, danger, run: () => void requestVaultAction(action) };
  }

  function vaultCreationItems(parent: string) {
    return [vaultChangeItem('New note here…', { kind: 'new-note', parent }), vaultChangeItem('New folder…', { kind: 'new-folder', parent })];
  }

  function galleryBackgroundMenu(event: MouseEvent | KeyboardEvent) {
    if (!(galleryVisible && !event.defaultPrevented)) return;
    if (event instanceof KeyboardEvent && (event.isComposing || event.altKey || event.ctrlKey || event.metaKey ||
        !(event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10'))) return;
    event.preventDefault();
    if (openingNote || event instanceof KeyboardEvent && event.repeat) return;
    void showContextMenu(event, vaultCreationItems(galleryPath), galleryCrumb);
  }

  function showVaultMenu(event: MouseEvent | KeyboardEvent, path: string, entry: VaultEntry, noteId?: string, selection?: VaultTarget[], openNoteItem = openTreeNote) {
    if (selection?.length) {
      const qty = selection.length;
      void showContextMenu(event, [
        vaultChangeItem(`Move ${qty} items to folder…`, { kind: 'move-many', items: selection }),
        vaultChangeItem(`Move ${qty} items to Trash…`, { kind: 'remove-many', items: selection }, true),
      ]);
      return;
    }
    const items: (MenuAction | null)[] = entry === 'folder' ? [
      { label: 'Open in Gallery', run: () => void showGallery(path) },
      null,
      ...vaultCreationItems(path),
    ] : noteId ? [
      { label: card(noteId)?.generic ? 'Open in default app' : card(noteId)?.attachment ? 'Open attachment' : 'Open note', run: () => openNoteItem(noteId) },
      ...(card(noteId)?.generic ? [] : [{ label: 'Open in new tab', run: () => openNoteItem(noteId, true) }]),
      { label: 'Copy wikilink', run: () => void copyNoteLink(noteId) },
    ] : [];
    if (path) items.push(null,
      vaultChangeItem('Rename…', { kind: 'rename', path, entry }),
      vaultChangeItem('Move to folder…', { kind: 'move', path, entry }),
      ...(entry === 'note' && canQuickArchive(path) ? [{ label: 'Quick Archive', run: () => void quickArchive(path) }] : []),
      vaultChangeItem('Move to Trash…', { kind: 'remove', path, entry }, true),
    );
    else items.push(null, { label: 'Refresh files', run: () => void refreshCatalog() });
    void showContextMenu(event, items);
  }

  function showVaultSort(event: MouseEvent, view: 'files' | 'gallery') {
    const current = view === 'files' ? fileTreeSort : gallerySort;
    const items: (MenuAction | null)[] = [];
    for (const group of vaultSortGroups) {
      if (items.length) items.push(null);
      items.push(...group.map(({ order, label }) => ({ label, checked: order === current, run: () => {
        if (view === 'files') fileTreeSort = order;
        else gallerySort = order;
        persistLayout();
      } })));
    }
    void showContextMenu(event, items);
  }

  async function showContextMenu(event: MouseEvent | KeyboardEvent, items: (MenuAction | null)[], returnTo?: HTMLElement) {
    event.preventDefault();
    if (!loaded || switchingWorkspace || vaultChanging || quitting || nativeMenuOpen || noteMenu) return;
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    const trigger = event.currentTarget instanceof HTMLButtonElement ? event.currentTarget : undefined;
    const atPointer = event instanceof MouseEvent && event.type === 'contextmenu' && (event.clientX || event.clientY);
    const anchor = trigger ?? (event.target instanceof Element ? event.target : undefined);
    const rect = anchor?.getBoundingClientRect();
    const menu: NoteMenu = { items, x: Math.max(0, atPointer ? event.clientX : rect?.left ?? 16),
      y: Math.max(0, atPointer ? event.clientY : rect?.bottom ?? 16), returnTo: returnTo ?? trigger };
    if (isTauri()) {
      const request = ++menuRequest;
      const workspace = workspaceInfo;
      pendingMenu = { request, menu, workspace };
      nativeMenuOpen = true;
      try {
        const checked = items.findIndex(item => item?.checked);
        await desktop.popupContextMenu(request, items.map(item => item?.label ?? null), menu.x, menu.y, checked < 0 ? undefined : checked);
        // The menu event may be delivered just after the popup returns.
        return;
      } catch {
        if (pendingMenu?.request !== request || workspaceInfo !== workspace || !anchor?.isConnected) return;
        pendingMenu = undefined;
      } finally { nativeMenuOpen = false; }
    }
    noteMenu = menu;
    await tick();
    const dialog = noteMenuDialog;
    if (!dialog || noteMenu !== menu) return;
    if (!dialog.open) dialog.showModal();
    const bounds = dialog.getBoundingClientRect();
    dialog.style.left = `${Math.max(8, Math.min(menu.x, innerWidth - bounds.width - 8))}px`;
    dialog.style.top = `${Math.max(8, Math.min(menu.y, innerHeight - bounds.height - 8))}px`;
    dialog.querySelector('button')?.focus({ preventScroll: true });
  }

  function chooseNativeMenuItem(choice: ContextMenuChoice) {
    if (pendingMenu?.request !== choice.request) return;
    const { workspace, menu } = pendingMenu;
    pendingMenu = undefined;
    if (workspace !== workspaceInfo || switchingWorkspace || quitting) return;
    const action = menu.items[choice.index];
    if (!action) return;
    menu.returnTo?.focus({ preventScroll: true });
    action.run();
  }

  function dismissNoteMenu() {
    const target = noteMenu?.returnTo;
    noteMenuDialog?.close();
    noteMenu = undefined;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else editor?.focus();
  }

  function chooseNoteMenuItem(action: MenuAction) {
    dismissNoteMenu();
    action.run();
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

  async function writeClipboard(text: string) {
    if (isTauri()) await desktop.copyText(text);
    else await navigator.clipboard.writeText(text);
  }

  async function copyWorkspaceText(text: string, meaning: string) {
    try { await writeClipboard(text); }
    catch { error = `Could not copy the ${meaning}.`; }
  }

  function copyNoteLink(id: string, heading?: string) {
    return copyWorkspaceText(wikiText(id, heading), 'link');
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
      const note = await desktop.browseFile(active || null);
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

  let boardInsertion: { x: number; y: number } | undefined;

  async function showPicker(kind: PickerKind, at?: Point) {
    if (kind === 'template' && (!activeBoard || galleryVisible || workspaceInfo.kind !== 'folder')) return;
    if (!loaded || switchingWorkspace || ((kind === 'link' || kind === 'embed') && !editor && !(kind === 'embed' && activeBoard))) return;
    boardInsertion = kind === 'template' ? at ?? boardViewer?.templatePoint() : kind === 'embed' && activeBoard ? boardViewer?.insertionPoint() : undefined;
    if ((kind === 'open' || kind === 'open-new') && workspaceInfo.kind === 'none' && !summaries.length) {
      await openWorkspace();
      if (workspaceInfo.kind === 'none') return;
    }
    picker = kind;
    query = '';
    choice = 0;
    await tick();
    if (pickerDialog && !pickerDialog.open) pickerDialog.showModal();
    pickerInput?.focus();
    void refreshCatalog().then(() => { if (picker === kind) void loadAliasCatalog(true); });
  }

  function dismissPicker() {
    pickerDialog?.close();
    picker = '';
    if (activeBoard && !galleryVisible) boardViewer?.focus();
    else editor?.focus();
  }

  function choose(choice: AliasChoice | undefined, inNewTab = false) {
    if (!choice) return;
    const { note, alias } = choice;
    const kind = picker;
    dismissPicker();
    if (kind === 'template') {
      if (activeBoard && boardInsertion) void insertTemplate(activeBoard, note, boardInsertion);
    } else if (kind === 'embed' && activeBoard) {
      if (boardInsertion) addToBoard(activeBoard, boardInsertion, [alias ? `!${linkWithAlias(note, alias, active, resolveWiki)}` : embedMarkup(note)]);
    } else if (kind === 'link' || kind === 'embed') {
      if (!editor || editor.state.readOnly) return;
      const link = alias ? linkWithAlias(note, alias, active, resolveWiki) : wikiText(note.id);
      const path = vaultPath(note);
      const text = kind === 'embed' ? note.attachment && path ? attachmentMarkup(path) : link && `!${link}` : link;
      if (text) insertAtSelection(editor, text);
    } else if (kind === 'open-new') void openNote(note.id, undefined, true, { tab: nextTabKey() });
    else void openNote(note.id, undefined, true, { replaceTab: !inNewTab });
  }

  function pickerKey(event: KeyboardEvent) {
    if (event.isComposing) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      choice = Math.max(0, Math.min(results.length - 1, choice + (event.key === 'ArrowDown' ? 1 : -1)));
      document.getElementById(`choice-${choice}`)?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter') { event.preventDefault(); choose(results[choice], mod === '⌘' ? event.metaKey : event.ctrlKey); }
    else if (event.key === 'Escape') { event.preventDefault(); dismissPicker(); }
  }

  function showAliasMentions() {
    const note = card(active);
    if (note && note.group !== 'Files' && !switchingWorkspace) aliasMentionTarget = note;
  }

  function loadAliasMentions(id: string) {
    aliasMentionDrafts = searchDrafts();
    return desktop.aliasMentions(id, aliasMentionDrafts);
  }

  function dismissAliasMentions() {
    aliasMentionTarget = undefined;
    aliasMentionDrafts = {};
    void tick().then(() => editor?.focus());
  }

  function openAliasMention(hit: AliasMention) {
    const group = card(hit.id)?.group ?? 'Workspace';
    dismissAliasMentions();
    void openNote(hit.id, undefined, true, { hit: { ...hit, group }, replaceTab: true });
  }

  async function linkAliasMention(hit: AliasMention) {
    const target = aliasMentionTarget;
    const workspace = workspaceInfo;
    if (!target) return false;
    await openNote(hit.id, undefined, false, { replaceTab: true });
    const view = editor;
    if (!view || active !== hit.id || aliasMentionTarget !== target || workspaceInfo !== workspace) return false;
    const snapshot = view.state.doc;
    const session = sessions.get(hit.id);
    // Search runs against a snapshot. A draft must still match exactly; for
    // a saved note use its normal Rust revision and reject later local edits.
    if (!session || hit.line < 1 || hit.line > snapshot.lines || hit.column < 0) return false;
    if (Object.hasOwn(aliasMentionDrafts, hit.id) ? session.text !== aliasMentionDrafts[hit.id]
      : session.text !== session.saved || session.revision !== hit.revision) return false;
    const line = snapshot.line(hit.line);
    const from = line.from + hit.column;
    const to = from + hit.matched.length;
    const link = linkWithAlias(target, hit.matched, hit.id, resolveWiki);
    if (!link || to > line.to || snapshot.sliceString(from, to) !== hit.matched) return false;
    view.dispatch({ changes: { from, to, insert: link }, selection: { anchor: from + link.length }, userEvent: 'input', annotations: isolateHistory.of('full'), scrollIntoView: true });
    dismissAliasMentions();
    return true;
  }

  function dismissSearch() {
    if (backTarget >= 0) goInHistory(backTarget);
    else searchView?.setQuery('');
  }

  function vaultEditor(view: EditorView) {
    return editor === view && !activeSource && active.startsWith('vault-');
  }

  function editorAt(target: EventTarget | null) {
    const dom = target instanceof Element && !target.closest('.wb-properties') ? target.closest<HTMLElement>('.cm-editor') : undefined;
    return dom && EditorView.findFromDOM(dom);
  }

  async function addAttachments(view: EditorView, location: InsertRange, load: (root: string, folder: string) => Promise<ImportedAttachments>) {
    if (workspaceInfo.kind !== 'folder' || switchingWorkspace || !vaultEditor(view)) {
      error = 'Open a note in a folder vault to insert attachments.';
      return;
    }
    if (pendingAttachments.has(view)) { error = 'An attachment import is already in progress.'; return; }
    const root = workspaceInfo.root;
    const range = { from: location.from, to: location.to };
    pendingAttachments.set(view, range);
    try {
      const { paths, errors } = await load(root, destinationFolder(fileLocations.attachments, activePath));
      if (paths.length && workspaceInfo.kind === 'folder' && workspaceInfo.root === root && vaultEditor(view) && !switchingWorkspace) {
        const min = view.state.facet(hiddenFrontmatter);
        range.from = Math.max(range.from, min);
        range.to = Math.max(range.to, min);
        const insert = attachmentInsertion(view.state.doc, range, paths);
        pendingAttachments.delete(view);
        const selection = view.state.selection.main;
        view.dispatch({ changes: { ...range, insert },
          selection: selection.from === range.from && selection.to === range.to ? { anchor: range.from + insert.length } : undefined,
          userEvent: 'input.paste', annotations: isolateHistory.of('full'), scrollIntoView: view.hasFocus });
      } else if (paths.length) errors.push('Files are in the vault, but the original note is no longer open. Reinsert them using the attachment picker.');
      if (paths.length) void refreshCatalog();
      if (errors.length) error = errors.join(' ');
    } catch (reason) { error = String(reason); }
    finally { pendingAttachments.delete(view); }
  }

  function requestAttachmentNames(names: string[]) {
    if (!names.length || attachmentNames || switchingWorkspace || quitting) return Promise.resolve(null);
    return new Promise<string[] | null>(resolve => { attachmentNames = { names, resolve }; });
  }

  function finishAttachmentNames(names: string[] | null) {
    const prompt = attachmentNames;
    attachmentNames = undefined;
    prompt?.resolve(names);
  }

  async function loadFiles(root: string, folder: string, files: File[], clipboard: boolean): Promise<ImportedAttachments> {
    const paths: string[] = [], errors: string[] = [];
    const selected: { name: string; file: File }[] = [];
    for (const file of files.slice(0, 16)) {
      try {
        if (file.size > 32 * 1024 * 1024) throw new Error('Choose a file under 32 MiB.');
        selected.push({ name: attachmentFilename(file, clipboard), file });
      } catch (reason) { errors.push(`${file.name || 'Attachment'}: ${reason}`); }
    }
    if (selected.length) {
      const names = await requestAttachmentNames(selected.map(item => item.name));
      if (!names) return { paths, errors: [] };
      for (const [at, { file }] of selected.entries()) {
        try { paths.push(await desktop.importAttachment(root, names[at], file, folder)); }
        catch (reason) { errors.push(`${names[at]}: ${reason}`); }
      }
    }
    if (files.length > 16) errors.push('Only the first 16 attachments were imported.');
    return { paths, errors };
  }

  async function importNativeSelection(root: string, folder: string, token: string, suggested: string[]) {
    const names = await requestAttachmentNames(suggested);
    return names ? desktop.importDrop(root, token, names, folder) : { paths: [], errors: [] };
  }

  async function importNativeClipboard(root: string, folder: string) {
    const pending = await desktop.prepareClipboard();
    return pending ? importNativeSelection(root, folder, pending.token, pending.names) : { paths: [], errors: [] };
  }

  function pasteAttachment(event: ClipboardEvent) {
    if (event.target instanceof Element && event.target.closest('.wb-table-editor')) return;
    const board = boardAt(event.target);
    if (board && boardViewer?.paste(event)) return;
    const view = editorAt(event.target);
    if (!board && (!view || !vaultEditor(view) || switchingWorkspace)) return;
    const add = (load: (root: string, folder: string) => Promise<ImportedAttachments>) => {
      if (board) void addBoardAttachments(board, undefined, load);
      else if (view) void addAttachments(view, view.state.selection.main, load);
    };
    const data = event.clipboardData;
    const files = Array.from(data?.files ?? []);
    if (!files.length) for (const item of Array.from(data?.items ?? [])) {
      const file = item.kind === 'file' ? item.getAsFile() : null;
      if (file) files.push(file);
    }
    if (files.length) {
      event.preventDefault();
      event.stopPropagation();
      add((root, folder) => loadFiles(root, folder, files, true));
    } else {
      const plain = data?.getData('text/plain');
      const fileUri = data?.getData('text/uri-list').split(/\r?\n/).some(line => /^file:\/\//i.test(line));
      // WKWebView may hide Finder file URLs from clipboardData. Never send or
      // intercept ordinary clipboard text (including a typed file:// URL).
      if (fileUri && (!plain || /^file:\/\//i.test(plain))) {
        event.preventDefault();
        event.stopPropagation();
        add(importNativeClipboard);
      } else if (!plain && !data?.getData('text/html')) {
        add(importNativeClipboard);
      }
    }
  }

  function dropVaultFiles(event: DragEvent, transfer: DataTransfer) {
    const board = boardAt(event.target);
    if (board) {
      const usable = (items: readonly VaultTarget[] | undefined) => (items ?? []).flatMap(item => {
        const file = item.noteId && item.noteId !== active ? card(item.noteId) : undefined;
        return file && vaultPath(file) === item.path ? [file] : [];
      });
      if (!usable(vaultDrag.peek(transfer)?.items).length) return;
      event.preventDefault();
      transfer.dropEffect = 'copy';
      if (event.type !== 'drop') return;
      event.stopPropagation();
      const files = usable(vaultDrag.take(transfer)?.items);
      const at = boardViewer!.insertionPoint(event);
      addToBoard(board, at, files.map(embedMarkup));
      boardViewer!.focus();
      return;
    }
    const view = editorAt(event.target);
    // Let folder rows handle moves; only intercept drops over this note.
    if (!view || !vaultEditor(view)) return;
    if (switchingWorkspace || vaultChanging || quitting || view.state.readOnly) return;
    const items = vaultDrag.peek(transfer)?.items;
    if (!items?.some(item => item.noteId && item.noteId !== active)) return;
    const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    if (pos === null) return;
    event.preventDefault();
    transfer.dropEffect = 'copy';
    if (event.type !== 'drop') return;
    event.stopPropagation();
    const files = vaultDrag.take(transfer)?.items;
    if (!files) return;
    const catalog = new Map(summaries.map(file => [file.id, file]));
    const markup = files.flatMap(item => {
      const file = item.noteId && item.noteId !== active ? catalog.get(item.noteId) : undefined;
      const path = vaultPath(file);
      if (!file || !path || path !== item.path) return [];
      if (file.attachment) return [file.generic ? wikiText(file.id) : attachmentMarkup(path)];
      const label = file.title.replace(/[\[\]|\r\n]/g, '').trim() || 'Note';
      const target = /[#\[\]|\r\n]/.test(path) || path.split('/').some(part => part.trim() !== part) ? file.id : `/${path}`;
      return [`[[${target}|${label}]]`];
    });
    if (!markup.length) return;
    const at = Math.max(pos, view.state.facet(hiddenFrontmatter));
    const insert = fileBlockInsertion(view.state.doc, { from: at, to: at }, markup);
    view.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length },
      userEvent: 'input.drop', annotations: isolateHistory.of('full'), scrollIntoView: true });
    view.focus();
  }

  function dragAttachment(event: DragEvent) {
    const transfer = event.dataTransfer;
    if (transfer && Array.from(transfer.types).includes(vaultDragType)) {
      if (!Array.from(transfer.types).includes(tabDragType)) dropVaultFiles(event, transfer);
      return;
    }
    if (!containsFiles(transfer)) return;
    event.preventDefault();
    const board = boardAt(event.target);
    if (board) {
      if (transfer) transfer.dropEffect = 'copy';
      if (event.type !== 'drop') return;
      event.stopPropagation();
      const files = Array.from(transfer?.files ?? []);
      if (files.length) void addBoardAttachments(board, event, (root, folder) => loadFiles(root, folder, files, false));
      return;
    }
    const view = editorAt(event.target);
    if (event.dataTransfer) event.dataTransfer.dropEffect = view && vaultEditor(view) ? 'copy' : 'none';
    if (event.type !== 'drop') return;
    event.stopPropagation();
    if (!view || !vaultEditor(view)) return;
    const at = view.posAtCoords({ x: event.clientX, y: event.clientY }, false);
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (at !== null && files.length) {
      view.focus();
      void addAttachments(view, { from: at, to: at }, (root, folder) => loadFiles(root, folder, files, false));
    }
  }

  function nativeAttachmentDrop({ token, names, x, y }: AttachmentDrop) {
    const under = document.elementFromPoint(x, y);
    const board = boardAt(under);
    if (board) {
      void addBoardAttachments(board, { clientX: x, clientY: y }, (root, folder) => importNativeSelection(root, folder, token, names));
      return;
    }
    const view = editorAt(under);
    if (!view || !vaultEditor(view)) return;
    const at = view.posAtCoords({ x, y }, false);
    if (at !== null) {
      view.focus();
      void addAttachments(view, { from: at, to: at }, (root, folder) => importNativeSelection(root, folder, token, names));
    }
  }

  function showAttachments() {
    if (workspaceInfo.kind !== 'folder' || !editor || !vaultEditor(editor) || switchingWorkspace) return;
    attachmentPicker = { root: workspaceInfo.root, view: editor };
  }

  function dismissAttachments() {
    const previous = attachmentPicker;
    attachmentPicker = undefined;
    void tick().then(() => { if (previous && vaultEditor(previous.view)) previous.view.focus(); });
  }

  function chooseAttachments(load: (root: string, folder: string) => Promise<ImportedAttachments>) {
    if (!attachmentPicker) return;
    const { view } = attachmentPicker;
    dismissAttachments();
    void addAttachments(view, view.state.selection.main, load);
  }

  async function showTags() {
    if (!loaded || switchingWorkspace || browsing || tagsOpen) return;
    if (picker) dismissPicker();
    if (filesVisible) closeFiles();
    if (settingsOpen) dismissSettings();
    if (noteMenu) dismissNoteMenu();
    attachmentPicker = undefined;
    const current = workspaceInfo;
    await refreshCatalog();
    if (workspaceInfo === current && !switchingWorkspace) tagsOpen = true;
  }

  function dismissTags() {
    tagsOpen = false;
    void tick().then(() => { if (searchVisible) searchView?.focus(false); else editor?.focus(); });
  }

  function searchForTag(name: string) {
    void showSearch(`tag:#${name}`);
  }

  async function showSearch(initial?: string) {
    tagsOpen = false;
    attachmentPicker = undefined;
    if (!loaded || switchingWorkspace) return;
    if (initial === undefined && workspaceInfo.kind === 'none' && !summaries.length) {
      await openWorkspace();
      if (workspaceInfo.kind === 'none') return;
    }
    if (browsing) return;
    if (noteMenu) dismissNoteMenu();
    if (picker) dismissPicker();
    if (filesVisible) closeFiles();
    if (settingsOpen) dismissSettings();
    const range = editor?.state.selection.main;
    const selected = range && !range.empty ? editor?.state.sliceDoc(range.from, Math.min(range.to, range.from + 240)) ?? '' : '';
    const current = workspaceInfo;
    await refreshCatalog();
    if (workspaceInfo !== current || switchingWorkspace || vaultChanging || quitting) return;
    if (searchVisible) {
      if (initial === undefined) searchView?.focus(); else searchView?.setQuery(initial);
      return;
    }
    const query = initial ?? (!selected.includes('\n') ? literalQuery(selected) : '');
    await openSearch(query, activeTab && !tabActivity.get(activeTab)?.pinned ? activeTab : nextTabKey());
  }

  async function openSearch(query: string, tab: string, index?: number, focus = true) {
    if (galleryVisible) galleryCards?.clearSelection();
    snapshotTab();
    const ordinal = leaveEditor();
    const history = historyFor(tab);
    addTab(tab);
    tabHistories.set(tab, index !== undefined ? { entries: history.entries, index }
      : visitView(history.entries.length ? history : visitView(emptyViewHistory, launcherLocation), { searchQuery: query }));
    activeTab = tab;
    markTabUsed(tab);
    drawer = false;
    await tick();
    if (ordinal !== openOrdinal) return;
    persistLayout();
    if (focus) searchView?.focus();
  }

  function rememberSearch(query: string) {
    const { entries, index } = viewHistory;
    if (!activeTab || !searchVisible) return;
    tabHistories.set(activeTab, { entries: entries.map((entry, i) => i === index ? { searchQuery: query } : entry), index });
    clearTimeout(positionTimer);
    positionTimer = setTimeout(persistLayout, 110);
  }

  function chooseSearchHit(hit: NoteHit, event: MouseEvent | KeyboardEvent) {
    const inNewTab = mod === '⌘' ? event.metaKey : event.ctrlKey;
    void openNote(hit.id, undefined, true, { hit, replaceTab: !inNewTab });
  }

  function searchDrafts() {
    return Object.fromEntries([...sessions].filter(([, session]) => session.text !== session.saved).map(([id, session]) => [id, session.text]));
  }

  function completionTags(id: string, text: string) {
    if (switchingWorkspace || workspaceInfo.kind === 'none') return Promise.resolve([]);
    const drafts = { ...searchDrafts(), [id]: text };
    const entries = Object.entries(drafts);
    const cached = caretTagRequest;
    const now = Date.now();
    if (cached?.workspace === workspaceInfo && cached.until > now && Object.keys(cached.drafts).length === entries.length &&
      entries.every(([key, draft]) => cached.drafts[key] === draft)) return cached.promise;
    const promise = desktop.tags(drafts).catch(() => {
      if (caretTagRequest?.promise === promise) caretTagRequest = undefined;
      return [];
    });
    caretTagRequest = { workspace: workspaceInfo, drafts, until: now + 10_000, promise };
    return promise;
  }

  async function showSettings(section: SettingsSection = 'general', opener?: HTMLElement) {
    if (settingsOpen && section === 'general') { dismissSettings(); return; }
    if (browsing || !loaded || switchingWorkspace || quitting) return;
    if (!settingsOpen) {
      if (noteMenu) dismissNoteMenu();
      if (picker) dismissPicker();
      if (filesVisible) closeFiles();
      const trigger = opener ?? document.activeElement;
      settingsTrigger = trigger instanceof HTMLElement && trigger !== document.body && !trigger.closest('dialog') ? trigger : undefined;
      clearTimeout(drawerTimer);
      drawerTimer = undefined;
      snippetDraft = snippetSource;
      snippetMessage = '';
      settingsOpen = true;
    }
    settingsSection = section;
    await tick();
    if (settingsOpen && settings) {
      if (!settings.open) settings.showModal();
      settings.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
  }

  function setPropertiesMode(mode: PropertyDisplay) {
    propertiesMode = mode;
    try { localStorage.setItem(`${layoutKey}.properties-mode`, mode); } catch { /* Optional. */ }
    if (editor) configureView(editor);
  }

  function saveProperty(view: EditorView, previous: string | undefined, next?: PropertyInput) {
    if (editor !== view) return 'The note is no longer open.';
    const problem = updateProperty(view, previous, next);
    if (problem) return problem;
    if (next) {
      const name = next.name.trim().toLowerCase();
      if (propertySchema[name] !== next.type) {
        propertySchema = { ...propertySchema, [name]: next.type };
        try { localStorage.setItem(`${layoutKey}.property-types`, JSON.stringify(propertySchema)); } catch { /* Optional. */ }
        if (editor) configureView(editor);
      }
    }
  }

  function applySnippet() {
    const source = snippetDraft.trim();
    if (source && !htmlSnippet(document, source)) {
      snippetMessage = 'No supported styles found. Try .example { color: teal; }';
      return;
    }
    snippetSource = source;
    try {
      if (source) localStorage.setItem(`${layoutKey}.html-snippet`, source);
      else localStorage.removeItem(`${layoutKey}.html-snippet`);
      snippetMessage = source ? 'HTML styles applied.' : 'HTML styles cleared.';
    } catch { snippetMessage = 'Applied for this session only.'; }
  }

  function dismissSettings() {
    settings?.close();
    settingsOpen = false;
    const trigger = settingsTrigger;
    settingsTrigger = undefined;
    if (trigger?.isConnected && !trigger.closest('[inert]')) trigger.focus();
    if (!trigger || document.activeElement !== trigger) returnFromFileTree();
  }

  async function refreshCurrent() {
    await refreshCatalog();
    const id = active;
    if (!id || galleryVisible) return;
    rememberPosition();
    if (await flush(id) && active === id && !galleryVisible) await openNote(id, undefined, true, { reload: true });
  }

  function runShortcut(command: WorkspaceShortcut): boolean {
    if (quitting || switchingWorkspace) return false;
    if (vaultChanging || resolvingSyncConflict) return true;
    if (palette) {
      if (command === 'command-palette' || command === 'close-tab') void dismissCommandPalette();
      else if (command === 'quit') void quitAfterSaving();
      else return false;
      return true;
    }
    if (command === 'command-palette') return showCommandPalette();
    if (attachmentNames) {
      if (command === 'close-tab') finishAttachmentNames(null);
      else if (command === 'quit') void quitAfterSaving();
      return true;
    }
    if (templateDraft) {
      if (command === 'close-tab') dismissTemplate();
      else if (command === 'quit') void quitAfterSaving();
      return true;
    }
    if (vaultAction) {
      if (command === 'close-tab') dismissVaultAction();
      else if (command === 'quit') void quitAfterSaving();
      return true;
    }
    switch (command) {
      case 'quit': void quitAfterSaving(); return true;
      case 'close-tab':
        if (browsing) return true;
        const taskStatus = editor?.dom.querySelector<HTMLDialogElement>('.wb-task-status[open]');
        if (taskStatus) taskStatus.close();
        else if (settingsOpen) dismissSettings();
        else if (noteMenu) dismissNoteMenu();
        else if (aliasMentionTarget) dismissAliasMentions();
        else if (noteNavigator) dismissNavigator();
        else if (tagsOpen) dismissTags();
        else if (attachmentPicker) dismissAttachments();
        else if (filesVisible) closeFiles();
        else if (picker) dismissPicker();
        else closeTabOrWindow();
        return true;
      case 'minimize': void nativeWindow.minimize().catch(() => {}); return true;
      case 'fullscreen': void nativeWindow.isFullscreen().then(value => nativeWindow.setFullscreen(!value)).catch(() => {}); return true;
      case 'settings': void showSettings(); return true;
      case 'search-all': void showSearch(); return true;
      case 'open-vault': void openWorkspace(); return true;
    }
    if (noteMenu || settingsOpen || aliasMentionTarget || noteNavigator || tagsOpen || attachmentPicker || browsing) return false;
    if (filesVisible && command !== 'open-file' && command !== 'browse-file') return false;
    switch (command) {
      case 'new-tab': if (!picker) showNewTab(); return true;
      case 'next-tab': case 'previous-tab': {
        if (picker || tabs.length < 2) return false;
        const index = activeTab ? tabs.indexOf(activeTab) : -1;
        const next = index < 0 ? 0 : (index + (command === 'next-tab' ? 1 : -1) + tabs.length) % tabs.length;
        activateTab(tabs[next]);
        return true;
      }
      case 'find': case 'find-next': case 'find-previous': {
        if (galleryVisible || !editor || picker) return false;
        if (command === 'find' && !editor.dom.contains(document.activeElement)) editor.focus();
        (command === 'find' ? openSearchPanel : command === 'find-next' ? findNext : findPrevious)(editor);
        return true;
      }
      case 'open-file': showFiles(); break;
      case 'browse-file': void browseDirect(); break;
      case 'quick-open': void showPicker('open'); break;
      case 'link': if (galleryVisible || activeSource) return false; void showPicker('link'); break;
      case 'save': if (active) void flush(active); break;
      case 'refresh': if (!picker) void refreshCurrent(); break;
      case 'sidebar': toggleRail(); break;
      case 'file-tree':
        if (picker || workspaceInfo.kind !== 'folder' || document.querySelector('dialog[open]')) return false;
        toggleFileTreeFocus();
        break;
      case 'focus-mode': toggleFocusMode(); break;
      case 'new-note': if (!picker) void createNote(); break;
      case 'new-board': if (!picker) void createBoard(); break;
      case 'add-property':
        if (galleryVisible || activeSource || !editor || picker || editor.state.readOnly) return false;
        if (!live) switchLive(true, false);
        startPropertyDraft(editor);
        break;
    }
    return true;
  }

  function bridgeKeys(event: KeyboardEvent) {
    const target = event.target;
    if (event.key === 'Escape' && !event.repeat && !event.isComposing && !event.defaultPrevented &&
        !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        galleryVisible && !(openingNote || nativeMenuOpen || document.querySelector('dialog[open]')) &&
        target instanceof Node && (galleryFrame?.contains(target) || galleryCrumb?.parentElement?.contains(target))) {
      const cleared = galleryCards?.clearSelection();
      const backToParent = galleryPath && backLocation && 'galleryPath' in backLocation && backLocation.galleryPath === parentPath(galleryPath);
      if (cleared || backToParent) {
        event.preventDefault();
        event.stopPropagation();
        if (!cleared) goInHistory(backTarget);
        return;
      }
    }
    const inTable = event.target instanceof Element && !!event.target.closest('.wb-table-editor');
    if (!settingsOpen && !inTable && !galleryVisible && !(event.target instanceof Element && event.target.closest('.vault-tree')) && event.key === 'F2' && !event.repeat && !event.isComposing && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && renameActiveNote()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const command = workspaceShortcut(event, mod === '⌘');
    if (event.repeat && (command === 'close-tab' || command === 'new-tab' || command === 'new-note' || command === 'new-board' || command === 'file-tree' || command === 'command-palette')) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const help = !inTable && event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.isComposing
      && !(event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input,textarea,select')))
      && !picker && !filesVisible && !noteMenu && !tagsOpen;
    if (command) {
      if (!runShortcut(command)) return;
    } else {
      if (!help || !loaded || switchingWorkspace || quitting || browsing || palette || vaultAction || attachmentNames || templateDraft || attachmentPicker || aliasMentionTarget || noteNavigator) return;
      void showSettings('shortcuts');
    }
    event.preventDefault();
    event.stopPropagation();
  }

  function moveTab(id: string, target: string, side: DropSide) {
    const next = reorderTabs(tabs, id, target, side);
    if (next === tabs) return;
    tabs = next;
    persistLayout();
    tabAnnouncement = `${tabTitle(id)} moved to position ${tabs.indexOf(id) + 1} of ${tabs.length}.`;
  }

  function galleryBackgroundClick(event: MouseEvent) {
    if (galleryVisible && event.target instanceof Element && !event.target.closest('.gallery-card')) galleryCards?.clearSelection();
  }

  function startGalleryDrag(event: DragEvent, items: VaultTarget[]) {
    if (!event.dataTransfer || !galleryVisible || !canDropVaultItems()) { event.preventDefault(); return; }
    finishGalleryDrag();
    galleryDragToken = vaultDrag.start(event.dataTransfer, items);
  }

  function finishGalleryDrag() {
    vaultDrag.finish(galleryDragToken);
    galleryDragToken = undefined;
    clearVaultDropTarget();
  }

  function clearVaultDropTarget() {
    vaultDropTarget?.removeAttribute('data-vault-drop-active');
    vaultDropTarget = undefined;
  }

  function canDropVaultItems() {
    return loaded && workspaceInfo.kind === 'folder' && !switchingWorkspace && !vaultChanging && !quitting &&
      !creatingNote && !openingNote && !vaultAction && !closingTabs.size;
  }

  function vaultDropDestination(event: DragEvent) {
    if (!canDropVaultItems() || !(event.target instanceof Element)) return;
    const area = event.currentTarget;
    if (area === galleryFrame) {
      if (!galleryVisible) return;
      const folder = event.target.closest<HTMLElement>('[data-gallery-folder]');
      // A note card is not a folder. In particular, don't fall back to the
      // current folder when the user aims at an invalid folder card.
      if (folder) return { target: folder, parent: folder.dataset.galleryFolder! };
      if (!event.target.closest('[data-gallery-note]')) return { target: galleryFrame, parent: galleryPath };
    } else {
      const target = event.target.closest<HTMLElement>('[data-vault-drop-folder]');
      if (target) return { target, parent: target.dataset.vaultDropFolder! };
    }
  }

  function vaultSurfaceDragOver(event: DragEvent) {
    const destination = vaultDropDestination(event);
    const transfer = event.dataTransfer;
    if (!destination || !transfer || !vaultDrag.moveTo(transfer, destination.parent)) { clearVaultDropTarget(); return; }
    event.preventDefault();
    transfer.dropEffect = 'move';
    if (vaultDropTarget !== destination.target) {
      clearVaultDropTarget();
      vaultDropTarget = destination.target;
      vaultDropTarget.setAttribute('data-vault-drop-active', '');
    }
  }

  function vaultSurfaceDragLeave(event: DragEvent) {
    if (vaultDropTarget && event.target instanceof Node && vaultDropTarget.contains(event.target) &&
      !(event.relatedTarget instanceof Node && vaultDropTarget.contains(event.relatedTarget))) clearVaultDropTarget();
  }

  function vaultSurfaceDrop(event: DragEvent) {
    const destination = vaultDropDestination(event);
    clearVaultDropTarget();
    const action = destination && vaultDrag.takeMove(event.dataTransfer, destination.parent);
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    void requestVaultAction(action);
  }

  function startTabDrag(event: DragEvent, id: string, floating: boolean) {
    const transfer = event.dataTransfer;
    if (!transfer) return;
    finishTabDrag();
    const noteId = tabNote(id);
    const path = vaultPath(card(noteId));
    if (path) tabVaultDragToken = vaultDrag.start(transfer, [{ path, entry: 'note', noteId }]);
    transfer.effectAllowed = 'move';
    // WebKit requires a payload. Do not expose the note's ID or contents.
    transfer.setData(tabDragType, 'tab');
    clearTimeout(drawerTimer);
    drawerTimer = undefined;
    tabDrag = { id, floating };
    tabDrop = undefined;
  }

  function finishTabDrag() {
    vaultDrag.finish(tabVaultDragToken);
    tabVaultDragToken = undefined;
    clearVaultDropTarget();
    tabDrag = undefined;
    tabDrop = undefined;
  }

  function tabDropTarget(event: DragEvent, floating: boolean) {
    if (!tabDrag || tabDrag.floating !== floating || !(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>('[data-tab-key]');
    const nav = event.currentTarget as HTMLElement;
    const rows = [...nav.querySelectorAll<HTMLElement>('[data-tab-key]:not([inert])')];
    const target = row && rows.includes(row) ? row : rows.find(item => event.clientY <= item.getBoundingClientRect().bottom) ?? rows.at(-1);
    if (!target) return;
    const { top, height } = target.getBoundingClientRect();
    return { id: target.dataset.tabKey!, side: (event.clientY < top + height / 2 ? 'before' : 'after') as DropSide };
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
    if (!event.isComposing && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) showTabMenu(event, id);
    else railKeys(event);
  }

  function railKeys(event: KeyboardEvent, id?: string) {
    if (!event.isComposing && id && (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) {
      void showNoteMenu(event, id);
      return;
    }
    if (event.isComposing || !['j', 'k', 'ArrowDown', 'ArrowUp'].includes(event.key) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!(event.target instanceof HTMLButtonElement) || !event.target.matches('[data-nav]')) return;
    const panel = event.target.closest('.rail-inner');
    const buttons = [...(panel?.querySelectorAll<HTMLButtonElement>('[data-nav]') ?? [])].filter(item => !item.closest('[inert]'));
    const index = buttons.indexOf(event.target);
    if (index === -1) return;
    event.preventDefault();
    const offset = event.key === 'j' || event.key === 'ArrowDown' ? 1 : -1;
    buttons[Math.max(0, Math.min(buttons.length - 1, index + offset))]?.focus();
  }

  onMount(() => {
    let mounted = true;
    watchingVault = true;
    const listeners: (() => void)[] = [];
    window.addEventListener('keydown', bridgeKeys, true);
    window.addEventListener('keydown', escapeViewer);
    window.addEventListener('paste', pasteAttachment, true);
    window.addEventListener('dragover', dragAttachment, true);
    window.addEventListener('drop', dragAttachment, true);
    window.addEventListener('drop', clearVaultDropTarget, true);
    window.addEventListener('dragend', finishGalleryDrag, true);
    window.addEventListener('dragend', finishTabDrag, true);
    window.addEventListener('pagehide', persistLayout);
    window.addEventListener('pagehide', persistVaultExpanded);
    window.addEventListener('focus', checkIdleTabs);
    document.addEventListener('visibilitychange', checkIdleTabs);
    const idleTimer = setInterval(checkIdleTabs, 60_000);
    void (async () => {
      try {
        const exitUnsub = await desktop.onExitRequested(() => { void quitAfterSaving(); });
        if (!mounted) { exitUnsub(); return; }
        listeners.push(exitUnsub);
        for (const register of [() => desktop.onFilesOpened(receiveFiles), () => desktop.onVaultFilesChanged(vaultFilesChanged), () => desktop.onBrowseRequested(browseDirect), () => desktop.onShortcut(runShortcut), () => desktop.onAttachmentDrop(nativeAttachmentDrop), () => desktop.onContextMenuChoice(chooseNativeMenuItem)]) {
          const stop = await register();
          if (!mounted) { stop(); return; }
          listeners.push(stop);
        }
        await desktop.workspaceReady();
        const selected = await desktop.workspace();
        if (!mounted) return;
        await loadWorkspace(selected, () => mounted);
        if (!mounted) return;
        await receiveFiles();
        if (mounted) await recoverLegacyDraft();
      } catch (e) { if (mounted) { loaded = true; error = String(e); } }
    })();
    return () => {
      mounted = false;
      watchingVault = false;
      ++catalogOrdinal;
      ++openOrdinal;
      clearTimeout(vaultRefreshTimer);
      pendingMenu = undefined;
      readyForFiles = false;
      listeners.forEach(unlisten => unlisten());
      window.removeEventListener('keydown', bridgeKeys, true);
      window.removeEventListener('keydown', escapeViewer);
      window.removeEventListener('paste', pasteAttachment, true);
      window.removeEventListener('dragover', dragAttachment, true);
      window.removeEventListener('drop', dragAttachment, true);
      window.removeEventListener('drop', clearVaultDropTarget, true);
      window.removeEventListener('dragend', finishGalleryDrag, true);
      window.removeEventListener('dragend', finishTabDrag, true);
      finishGalleryDrag();
      finishTabDrag();
      window.removeEventListener('pagehide', persistLayout);
      window.removeEventListener('pagehide', persistVaultExpanded);
      persistVaultExpanded();
      window.removeEventListener('focus', checkIdleTabs);
      document.removeEventListener('visibilitychange', checkIdleTabs);
      clearInterval(idleTimer);
      clearTimeout(positionTimer);
      clearTimeout(drawerTimer);
      destroyEditor();
      clearTimeout(positionTimer);
    };
  });
</script>

{#snippet sidebar(floating: boolean)}
      {@const panel = floating ? 'drawer' : 'dock'}
      <div class="rail-titlebar" data-tauri-drag-region></div>
      <div class="rail-view-switch" role="group" aria-label="Sidebar view">
        <button type="button" aria-label="Show tabs" aria-pressed={railView === 'tabs'} aria-controls={`rail-${panel}-tabs`} onclick={() => setRailView('tabs')}><Layers2 size={14} aria-hidden="true" /> Tabs</button>
        <button type="button" aria-label="Show files" aria-pressed={railView === 'files'} aria-controls={`rail-${panel}-files`} onclick={() => setRailView('files')}><FolderOpen size={14} aria-hidden="true" /> Files</button>
      </div>
      {#if workspaceInfo.kind === 'folder'}
        <button type="button" class="rail-gallery" aria-pressed={galleryVisible} aria-controls={galleryVisible ? 'vault-gallery' : undefined} disabled={!loaded}
          onclick={toggleGallery}><Grid2X2 size={14} aria-hidden="true" /> Gallery</button>
      {/if}
      <div class="rail-inner rail-tabs-view" id={`rail-${panel}-tabs`} hidden={railView !== 'tabs'}>
        <button type="button" class="rail-new-tab" aria-label="New tab" title={`New tab (${mod} T)`} onclick={showNewTab}><Plus size={15} aria-hidden="true" /> New tab</button>
        <nav aria-label="Vertical note tabs" class="vertical-tabs" ondragover={(event) => tabDragOver(event, floating)}
          ondragleave={(event) => { if (tabDrag?.floating === floating && !event.currentTarget.contains(event.relatedTarget as Node | null)) tabDrop = undefined; }}
          ondrop={(event) => tabDropOn(event, floating)}>
          {#each tabs as tab (tab)}
            {@const location = tabView(tab)}
            {@const id = 'id' in location ? location.id : undefined}
            {@const note = id ? card(id) : undefined}
            {@const title = tabTitle(tab)}
            <div class="tab-slot" data-tab-key={tab} data-tab-id={id ?? ('searchQuery' in location ? 'search' : 'gallery')}>
              <div class="tab-row" class:active={activeTab === tab} class:dragging={tabDrag?.id === tab && tabDrag.floating === floating}
                class:drop-before={tabDrag?.floating === floating && tabDrop?.id === tab && tabDrop.side === 'before'}
                class:drop-after={tabDrag?.floating === floating && tabDrop?.id === tab && tabDrop.side === 'after'}>
                <button class="tab-main" draggable="true" ondragstart={(event) => startTabDrag(event, tab, floating)} ondragend={finishTabDrag}
                  aria-keyshortcuts="Alt+Shift+ArrowUp Alt+Shift+ArrowDown" aria-current={activeTab === tab ? 'page' : undefined} data-nav onkeydown={(event) => tabKeys(event, tab)} oncontextmenu={(event) => showTabMenu(event, tab)} onclick={() => activateTab(tab)}>
                  {#if tabActivity.get(tab)?.pinned}<Pin size={15} aria-label="Pinned" role="img" />
                  {:else if 'searchQuery' in location}<Search size={15} aria-label="Search" role="img" />
                  {:else if id === undefined}<Grid2X2 size={15} aria-label="Gallery" role="img" />
                  {:else if isBoard(note?.path) || fileSessions.get(id) instanceof BoardSession}<PenLine size={15} />
                  {:else if note?.attachment}{#if attachmentTab(note.path ?? '')?.kind === 'image'}<ImageIcon size={15} />{:else}<Paperclip size={15} />{/if}
                  {:else}<FileText size={15} />{/if}<span>{title}</span></button>
                <button class="tab-close" title="Close tab" aria-label={`Close ${id === '' ? 'new tab' : title}`} onclick={() => closeTab(tab)}><X size={13} /></button>
              </div>
            </div>
          {/each}
        </nav>
        {#if !tabs.length}<p class="rail-empty">No open tabs</p>{/if}
      </div>
      <div class="rail-inner rail-files-view" id={`rail-${panel}-files`} hidden={railView !== 'files'}>
        {#if workspaceInfo.kind === 'folder'}
          <button type="button" class="icon-button rail-sort" aria-label="Sort file tree" aria-haspopup="menu" title="Sort file tree" disabled={!loaded || vaultChanging}
            onclick={event => showVaultSort(event, 'files')}><ArrowDownUp size={14} aria-hidden="true" /></button>
          {#key workspaceInfo.root}
            <VaultTree folders={vaultFolders} notes={/^(modified|created)/.test(fileTreeSort) ? summaries : linkFiles} sort={fileTreeSort} name={workspaceInfo.name} {active} {vaultDrag} expanded={vaultExpanded}
              busy={!loaded || vaultChanging || creatingNote} onToggle={toggleVaultFolder} onOpen={openTreeNote}
              onAction={requestVaultAction} vim={modal} onExit={returnFromFileTree} onMenu={showVaultMenu} />
          {/key}
        {:else if workspaceInfo.kind === 'none' && !summaries.length}
          <p class="rail-empty">No files open</p>
        {/if}
        {#each groups.filter(group => group === 'Workspace' ? workspaceInfo.kind === 'preview' : summaries.some(note => note.group === group)) as group (group)}
          {@const items = summaries.filter(note => note.group === group)}
          <div class="file-section">
            <button class="section-heading" data-nav onkeydown={(event) => railKeys(event)} aria-expanded={expanded[group]}
              aria-controls={`rail-${panel}-${group}`} onclick={() => expanded[group] = !expanded[group]}>
              <ChevronRight class="section-chevron" size={13} />
              {#if group === 'Capture'}<Inbox size={14} />{:else}<BookOpen size={14} />{/if}
              <span title={workspaceInfo.kind === 'folder' && group === 'Workspace' ? workspaceInfo.root : undefined}>{group === 'Workspace' ? workspaceName : group}</span>
            </button>
            <div id={`rail-${panel}-${group}`} class="rail-accordion" class:open={expanded[group]} inert={!expanded[group]} aria-hidden={!expanded[group]}>
              <div class="rail-accordion-body">
                {#each items.slice(0, sidebarLimit) as note (note.id)}
                  <button class="file-row" class:current={active === note.id} data-nav onkeydown={(event) => railKeys(event, note.id)} oncontextmenu={(event) => showNoteMenu(event, note.id)} title={note.path ?? note.title} onclick={(event) => openTreeNote(note.id, event.metaKey || event.ctrlKey)}><FileText size={14} /><span>{note.title}</span></button>
                {/each}
                {#if items.length > sidebarLimit}<button class="file-row" data-nav onclick={() => showPicker('open')}><Search size={14} /><span>Find more in Quick Open…</span></button>{/if}
              </div>
            </div>
          </div>
        {/each}
      </div>
      <div class="rail-footer"><button type="button" class="rail-settings rail-vault" aria-haspopup="menu" aria-label={`Switch vault, ${workspaceName} open`} title="Switch vault" disabled={!loaded} onclick={showVaultSwitcher}><FolderOpen size={15} aria-hidden="true" /><span>{workspaceInfo.kind === 'none' ? 'Open a vault' : workspaceName}</span><ChevronsUpDown size={13} aria-hidden="true" /></button><button type="button" class="rail-settings" title={`Settings (${mod} ,)`} disabled={!loaded} onclick={(event) => showSettings('general', event.currentTarget)}><Settings2 size={15} aria-hidden="true" /> Settings</button></div>
{/snippet}

<svelte:window onpointermove={trackPointer} onpointerup={endResize} onpointercancel={endResize} onblur={endResize} />

<div class="workspace" class:rail-collapsed={!railDocked} class:focus-mode={focusMode} class:resizing inert={quitting || switchingWorkspace || vaultChanging || resolvingSyncConflict} style:--rail-width={`${railWidth}px`}>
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
  <main class="note-pane" aria-label="Note workspace" style:--wb-editor-width={`${readableWidth ? editorWidth : editorAvailable || editorWidth}px`} style:--wb-editor-font-size={`${editorFontSize}px`}
    use:watchTitlebarUnderlap={{ active, activeTab, galleryVisible, searchVisible, showTable, activeWorkbookPath, activeBoard, attachment: activeNote?.attachment, loaded }}>
    <div class="top-edge" aria-hidden="true"></div>
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <header class="window-bar" onmousedown={dragHeader} onwheel={scrollUnderHeader}>
      <HistoryControls canBack={loaded && !switchingWorkspace && !vaultChanging && backTarget >= 0}
        canForward={loaded && !switchingWorkspace && !vaultChanging && forwardTarget >= 0}
        onBack={() => goInHistory(backTarget)} onForward={() => goInHistory(forwardTarget)} />
      <nav class="breadcrumbs" aria-label={galleryVisible ? 'Gallery path' : searchVisible ? 'Search path' : 'Note path'}
        ondragover={vaultSurfaceDragOver} ondragleave={vaultSurfaceDragLeave} ondrop={vaultSurfaceDrop}>
        {#if galleryVisible && workspaceInfo.kind === 'folder'}
          {#if galleryPath}
            <button type="button" class="path-folder" data-vault-drop-folder="" title={workspaceInfo.root} onclick={() => showGallery('')}>{workspaceName}</button>
            {#each ancestors(galleryPath).reverse() as folder (folder)}
              <ChevronRight size={13} aria-hidden="true" />
              <button type="button" class="path-folder" data-vault-drop-folder={folder} title={folder} onclick={() => showGallery(folder)}>{baseName(folder)}</button>
            {/each}
            <ChevronRight size={13} aria-hidden="true" />
          {/if}
          <!-- svelte-ignore a11y_no_noninteractive_element_interactions (the focused breadcrumb provides keyboard access to the folder menu) -->
          <strong aria-current="page" tabindex="-1" bind:this={galleryCrumb} data-vault-drop-folder={galleryPath} title={galleryPath || workspaceInfo.root}
            oncontextmenu={galleryBackgroundMenu} onkeydown={galleryBackgroundMenu}>{galleryPath ? baseName(galleryPath) : workspaceName}</strong>
        {:else}
          {#if workspaceInfo.kind === 'folder' && (!active || activePath)}
            <button type="button" class="path-folder" data-vault-drop-folder="" title={workspaceInfo.root} onclick={() => showGallery('')}>{workspaceInfo.name}</button>
            {#each ancestors(activePath ?? '').reverse() as folder (folder)}
              <ChevronRight size={13} aria-hidden="true" />
              <button type="button" class="path-folder" data-vault-drop-folder={folder} title={folder} onclick={() => showGallery(folder)}>{baseName(folder)}</button>
            {/each}
          {:else if workspaceInfo.kind !== 'none' || active}
            <span class="path-group">{activeNote?.group === 'Files' ? 'Files' : activeNote?.group === 'Capture' ? 'Capture' : workspaceName}</span>
          {/if}
          {#if workspaceInfo.kind !== 'none' || active}<ChevronRight size={13} class={activePath ? undefined : 'path-separator'} aria-hidden="true" />{/if}
          {#if activePath}
            <button type="button" class="note-title" title={`${activePath} — Rename file (F2)`} aria-label={`Rename ${shownName(activePath)}`} onclick={renameActiveNote}>{shownName(activePath)}</button>
          {:else}
            <strong title={activeNote?.path}>{searchVisible ? 'Search' : activeNote?.title ?? (activeBoard ? boardName : activeWorkbookPath ? baseName(activeWorkbookPath) : loaded && workspaceInfo.kind !== 'none' ? 'New tab' : 'Writeback')}</strong>
          {/if}
        {/if}
      </nav>
      {#if galleryVisible && workspaceInfo.kind === 'folder'}
        <span class="gallery-count">{galleryCount} {galleryCount === 1 ? 'item' : 'items'}</span>
        <button type="button" class="icon-button" aria-label="Sort Gallery" aria-haspopup="menu" title="Sort Gallery" disabled={!loaded || vaultChanging}
          onclick={event => showVaultSort(event, 'gallery')}><ArrowDownUp size={15} aria-hidden="true" /></button>
      {/if}
    </header>
    {#if closeProblem || error}
      <div class="status-banner error" role="alert"><span>{closeProblem?.text ?? error}</span>
        <button aria-label="Dismiss error" onclick={() => { if (closeProblem) closeProblem = undefined; else error = ''; }}><X size={14} /></button>
      </div>
    {/if}
    {#if message}<div class="status-banner" role="status"><span>{message}</span><button aria-label="Dismiss message" onclick={() => message = ''}><X size={14} /></button></div>{/if}
    {#if aiIssue && aiSettings.mode !== 'off'}<div class="status-banner" role="status"><span>{aiIssue}</span><button onclick={() => showSettings('ai')}>AI settings</button><button aria-label="Dismiss AI message" onclick={() => aiIssue = ''}><X size={14} /></button></div>{/if}
    <div class="editor-frame" hidden={!active || !!activeNote?.attachment || !!activeWorkbookPath || !!activeBoard || showTable} bind:this={editorFrame}>
      <div id="note-editor" class="editor-host" bind:this={editorHost} bind:clientWidth={editorAvailable}></div>
      {#if active && !activeNote?.attachment && !activeBoard && readableWidth && editorAvailable && editorFrame}
        <EditorWidthHandle bind:width={editorWidth} available={editorAvailable} frame={editorFrame} oncommit={persistLayout} />
      {/if}
    </div>
    {#if showTable && activeDelimiter}
      {#key active}
        <section class="spreadsheet-pane" aria-label="Table editor">
          <DelimitedEditor bind:this={tableGrid} text={tableText} delimiter={activeDelimiter} onedit={editTable} />
        </section>
      {/key}
    {/if}
    {#if renderedGalleryPath !== undefined && workspaceInfo.kind === 'folder'}
      <!-- svelte-ignore a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (Escape also clears the selection) -->
      <div class="gallery-frame" id="vault-gallery" role="group" data-gallery-scroll data-main-scroll={galleryVisible ? '' : undefined}
        class:retained={!galleryVisible} inert={!galleryVisible} bind:this={galleryFrame} oncontextmenu={galleryBackgroundMenu} onclick={galleryBackgroundClick}
        ondragover={vaultSurfaceDragOver} ondragleave={vaultSurfaceDragLeave} ondrop={vaultSurfaceDrop}>
        <VaultGallery bind:this={galleryCards} tab={activeTab} folder={galleryFolder} cardSize={gallerySize} readPreview={readGalleryPreview} readImage={readVaultImage} readAttachment={readGalleryAttachment}
          busy={openingNote?.tab === activeTab && openingNote?.ordinal === openOrdinal} onFolder={showGallery} onNote={openGalleryNote}
          onMenu={(event, { path, entry, noteId }, selection) => showVaultMenu(event, path, entry, noteId, selection, openGalleryNote)} onDrag={startGalleryDrag} />
      </div>
    {/if}
    {#if 'searchQuery' in activeLocation}
      {#key `${activeTab}:${viewHistory.index}`}
        <NoteSearch bind:this={searchView} initial={activeLocation.searchQuery} initialScroll={activeLocation.scroll} notes={summaries} drafts={searchDrafts}
          layout={searchLayout} sort={searchSort} matchCase={searchMatchCase} showMenu={showContextMenu}
          onOptions={next => {
            searchLayout = next.layout ?? searchLayout;
            searchSort = next.sort ?? searchSort;
            searchMatchCase = next.matchCase ?? searchMatchCase;
            persistLayout();
          }} onQuery={rememberSearch}
          choose={chooseSearchHit} dismiss={dismissSearch} onMenu={(event, id) => showNoteMenu(event, id)}
          cardSize={gallerySize} readPreview={readGalleryPreview} readImage={readVaultImage} readAttachment={readGalleryAttachment}
          busy={openingNote?.tab === activeTab && openingNote?.ordinal === openOrdinal} />
      {/key}
    {/if}
    {#if !galleryVisible && activeBoard}
      <!-- Keyed by session: a new board's ID changes when its file is created. -->
      {#key activeBoard}
        <section class="board-pane" aria-label="Whiteboard"><BoardEditor bind:this={boardViewer} session={activeBoard} {mod}
          embeds={boardEmbeds(activeBoard)} completion={boardCompletion(activeBoard)}
          onMenu={(event, items, returnTo) => { void showContextMenu(event, items, returnTo); }} onInsertEmbed={() => { void showPicker('embed'); }}
          onInsertTemplate={at => { void showPicker('template', at); }} onSaveTemplate={requestTemplate} rebase={(items, from) => rebaseItems(items, from, activeBoard.location)} hasTemplates={templates.length > 0} /></section>
      {/key}
    {:else if !galleryVisible && activeWorkbookPath && workspaceInfo.kind === 'folder'}
      {@const id = active}
      {#key id}
        <section class="spreadsheet-pane" aria-label="Workbook editor">
          <WorkbookEditor bind:this={workbookViewer} root={workspaceInfo.root} path={activeWorkbookPath}
            modifiedMs={activeNote?.modifiedMs ?? activeWorkbook?.modifiedMs ?? 0}
            session={activeWorkbook} onloaded={book => fileSessions.set(id, book)} ondiscard={() => discardWorkbook(id)} />
        </section>
      {/key}
    {:else if !galleryVisible && activeNote?.attachment && activePath && workspaceInfo.kind === 'folder'}
      {#key active}
        <AttachmentView bind:this={attachmentViewer} root={workspaceInfo.root} path={activePath} modifiedMs={activeNote.modifiedMs} page={attachmentPage}
          generic={activeNote.generic} onrename={renameActiveNote} onopen={() => void openManagedFile(active)} />
      {/key}
    {:else if !galleryVisible && !searchVisible && !active && loaded}
      <div class="launcher-frame" tabindex="-1" bind:this={launcher}>
        <NewTab notes={recentNotes} {mod} needsVault={workspaceInfo.kind === 'none'} onOpenVault={() => openWorkspace()} onSync={() => showSettings('sync')} onPreview={() => openWorkspace(true)}
          onOpenNote={openNote} onQuickOpen={() => showPicker('open')} onOpenFile={workspaceInfo.kind === 'none' ? browseDirect : showFiles} onSearch={() => showSearch()} onNewNote={() => createNote()} onNewBoard={workspaceInfo.kind === 'folder' ? () => createBoard() : undefined} />
      </div>
    {/if}
    {#if active && !activeNote?.attachment && !activeWorkbookPath && !activeBoard && !galleryVisible}
      {#if activeDelimiter}
        <button type="button" class="display-toggle glass" aria-label={showTable ? 'Show Source' : 'Show Table'} title={showTable ? 'Show Source' : 'Show Table'} onclick={toggleTableSource}>
          {#if showTable}<Braces size={17} aria-hidden="true" />{:else}<Grid2X2 size={17} aria-hidden="true" />{/if}
        </button>
      {:else if activeSource && activeFormat}
        <span class="source-mode-label glass" title="Source mode">{formatLabel(activeFormat)}</span>
      {:else}
        <button type="button" class="display-toggle glass" aria-label={displayAction} title={displayAction} onclick={() => switchLive(!live)}>
          {#if live}<Braces size={17} aria-hidden="true" />{:else}<BookOpen size={17} aria-hidden="true" />{/if}
        </button>
      {/if}
      <div class="sr-only" role="status">{status}</div><span class="sr-only">Ln {cursorLine}</span>
    {/if}
    {#if loaded && !switchingWorkspace && workspaceInfo.kind === 'folder'}
      {#if accountEnrollment === workspaceInfo.root}
        <AccountSyncStatus vaultKey={workspaceInfo.root} status={accountSnapshot} onPause={() => setAccountPaused(true)}
          onResume={() => setAccountPaused(false)} onSyncNow={runAccountTick}
          onResolveConflict={encryptedMode ? resolveSyncIssue : undefined}
          onOpenRecovery={encryptedMode ? undefined : () => { accountRecoveryRoot = workspaceInfo.kind === 'folder' ? workspaceInfo.root : ''; }} />
      {:else}
        <SyncStatus root={workspaceInfo.root} activePath={activePath ?? undefined} refreshKey={syncRefreshKey} protectedPaths={protectedSyncPaths} />
      {/if}
    {/if}
  </main>

</div>

{#if noteNavigator && activeNote && noteNavigator.id === active && !galleryVisible}
  <NoteNavigator mode={noteNavigator.mode} noteId={active} noteTitle={activeNote.title} text={noteNavigator.text} notes={summaries}
    resolve={fileLink} read={readNavigatorNote} jump={(id, offset) => { void openNote(id, undefined, true, { offset, replaceTab: true }); }}
    follow={navigateLinkedNote} dismiss={dismissNavigator} />
{/if}

{#if palette}<CommandPalette {...palette} choose={chooseCommand} dismiss={() => { void dismissCommandPalette(); }} />{/if}


{#if attachmentPicker}
  <AttachmentPicker root={attachmentPicker.root} choose={path => chooseAttachments(async () => ({ paths: [path], errors: [] }))}
    importFiles={files => chooseAttachments((root, folder) => loadFiles(root, folder, files, false))} dismiss={dismissAttachments} />
{/if}

{#if attachmentNames}
  <AttachmentNames names={attachmentNames.names} onsubmit={finishAttachmentNames} onclose={() => finishAttachmentNames(null)} />
{/if}

{#if templateDraft}
  <TemplateName name={templateDraft.name} folder={templateDraft.folder} selection={templateDraft.selection} onsave={saveTemplate} onclose={dismissTemplate} />
{/if}

{#if tagsOpen}
  <TagBrowser drafts={searchDrafts} choose={searchForTag} dismiss={dismissTags} />
{/if}

{#if aliasMentionTarget}
  {@const target = aliasMentionTarget}
  <AliasMentions title={target.title} load={() => loadAliasMentions(target.id)} open={openAliasMention} link={linkAliasMention} dismiss={dismissAliasMentions} />
{/if}

{#if vaultAction}
  {@const kind = vaultAction.kind}
  {@const moving = kind === 'move' || kind === 'move-many'}
  {@const removing = kind === 'remove' || kind === 'remove-many'}
  {@const label = kind === 'new-note' ? 'New note' : kind === 'new-folder' ? 'New folder' : kind === 'rename' ? 'Rename' : moving ? 'Move to folder' : 'Move to Trash'}
  <dialog class="picker vault-dialog legible" bind:this={vaultDialog} use:dismissBackdrop={dismissVaultAction} aria-label={label}
    oncancel={(event) => { event.preventDefault(); dismissVaultAction(); }}>
    <form onsubmit={(event) => { event.preventDefault(); void applyVaultAction(); }}>
      <h2>{label}</h2>
      {#if 'parent' in vaultAction && (kind === 'new-note' || kind === 'new-folder')}
        <p>In {vaultAction.parent || workspaceName}</p>
      {:else if 'path' in vaultAction && (kind !== 'rename' || vaultAction.path.includes('/'))}
        <p>{vaultAction.path}</p>
      {:else if 'items' in vaultAction}
        <p>{vaultAction.items.length} selected {vaultAction.items.length === 1 ? 'item' : 'items'}</p>
        <ul class="vault-batch-items" aria-label="Selected paths">
          {#each vaultAction.items as item (item.path)}<li>{item.path}</li>{/each}
        </ul>
      {/if}
      {#if kind === 'new-note' || kind === 'new-folder' || kind === 'rename'}
        <label>Name <input type="text" bind:value={vaultInput} placeholder={kind === 'new-note' ? 'Untitled' : undefined} required={kind !== 'new-note'} disabled={vaultChanging} /></label>
      {:else if vaultAction.kind === 'move' || vaultAction.kind === 'move-many'}
        {@const operation = vaultAction}
        {@const allow = (folder: string) => operation.kind === 'move' ? canMove(operation.path, operation.entry, folder) : validBatchDestination(operation.items, folder)}
        <label>Destination folder
          <select bind:value={vaultDestination} disabled={vaultChanging}>
            <option value="" disabled={!allow('')}>{workspaceName} (root)</option>
            {#each vaultFolders as folder (folder)}
              <option value={folder} disabled={!allow(folder)}>{folder}</option>
            {/each}
          </select>
        </label>
      {:else}
        <p>{kind === 'remove-many' ? 'These items, including everything in selected folders,' : 'entry' in vaultAction && vaultAction.entry === 'folder' ? 'This folder and everything in it' : 'This file'} will move to {#if fileLocations.trash === 'vault'}<code>.trash</code> in this vault{:else}the system trash{/if}, where you can recover {kind === 'remove-many' ? 'them' : 'it'}.</p>
      {/if}
      {#if vaultAction.kind === 'rename' && vaultAction.entry === 'note'}
        {#if isAttachmentPath(vaultAction.path)}
          <p>The file extension stays the same. Links to this attachment will update.</p>
        {:else}
          <label class="rename-update-links"><input type="checkbox" bind:checked={updateRenameLinks} disabled={vaultChanging} /> Update links to this note</label>
        {/if}
      {/if}
      {#if vaultProblem}<p class="vault-problem" role="alert">{vaultProblem}</p>{/if}
      <div class="vault-dialog-buttons">
        <button type="button" onclick={dismissVaultAction} disabled={vaultChanging}>Cancel</button>
        <button type="submit" disabled={vaultChanging} class:destructive={removing}>{vaultChanging ? 'Working…' : kind === 'new-note' || kind === 'new-folder' ? 'Create' : moving ? 'Move' : label}</button>
      </div>
    </form>
  </dialog>
{/if}

{#if accountRecoveryRoot && accountRecoveryRoot === accountEnrollment && accountRecoveryRoot === accountRoot}
  <AccountSyncRecovery root={accountRecoveryRoot} onClose={() => { accountRecoveryRoot = ''; }}
    onRestored={() => { if (!accountSnapshot.paused) queueAccountTick(0); }} />
{/if}

{#if settingsOpen}
  <Settings bind:dialog={settings} bind:section={settingsSection} {mod} workspace={workspaceInfo}
    {fileLocations} {vaultFolders} onFileLocationsChange={setFileLocations}
    {live} {modal} {lineNumbers} {spellcheck} {propertiesMode} {editorFontSize} {defaultFontSize} {readableWidth} {focusMode}
    theme={theme.preference} onTheme={setAppTheme}
    {imageBackgroundBlending} onImageBackgroundBlending={toggleImageBackgroundBlending}
    {gallerySize} onGallerySize={(size) => { gallerySize = size; persistLayout(); }}
    canResetWidth={editorWidth !== defaultEditorWidth} bind:snippetDraft {snippetMessage}
    vaults={switchable} onSwitchVault={root => { void openWorkspace(false, undefined, root); }}
    onClose={dismissSettings} onLive={value => switchLive(value)} onVim={toggleVim} onLineNumbers={toggleLineNumbers} onSpellcheck={toggleSpellcheck}
    onPropertiesMode={setPropertiesMode} onFontSize={setEditorFont} onReadableWidth={toggleReadableWidth} onFocusMode={toggleFocusMode}
    onResetWidth={() => { editorWidth = defaultEditorWidth; persistLayout(); }} onApplySnippet={applySnippet}
    onOpenVault={() => openWorkspace()} onOpenPreview={() => openWorkspace(true)}>
    {#snippet syncPanel()}
      {#if syncStartupError}
        <p role="alert">{syncStartupError}</p>
      {:else if !syncAccountStatus}
        <p role="status">Checking sync…</p>
      {:else if !syncAccountStatus.configured}
        <p role="status">Sync isn’t available in this build. Your vault stays on this device.</p>
      {:else if encryptedMode}
        {#if !encryptedAvailable}
          <p role="status">Encrypted sync isn’t available in this build. Nothing will sync unencrypted.</p>
        {:else}
          {#if syncAccountStatus.error}<p role="status">{syncAccountStatus.error}</p>{/if}
          {#if syncAuthError}<p role="alert">{syncAuthError}</p>{/if}
          {#if syncAccountStatus.signedIn}
            <EncryptedSyncSetup root={workspaceInfo.kind === 'folder' ? workspaceInfo.root : null}
              beforeCreate={async root => !(await Promise.all(bufferIds().map(flush))).includes(false) && root === accountRoot}
              onEnrolled={root => { void refreshAccountEnrollment(root).catch(() => { error = 'Could not verify encrypted enrollment.'; }); }}
              onOpen={root => { void openWorkspace(false, undefined, root); }} onOpenFolder={() => { void openWorkspace(); }}
              sync={accountEnrollment && accountEnrollment === accountRoot ? accountSnapshot : undefined}
              onPaused={setAccountPaused} onResolve={resolveSyncIssue}
              onRecovered={root => openWorkspace(false, root)} />
          {/if}
          <div class="row" class:sync-account={syncAccountStatus.signedIn}>
            <div><strong>Writeback account</strong><small role="status">{syncAuthBusy && !syncAccountStatus.signedIn || syncAccountStatus.signInPending ? 'Finish signing in in your browser' : syncAccountStatus.signedIn ? 'Signed in' : 'Sign in to sync your vaults'}</small></div>
            <button type="button" class="control" class:primary={!syncAccountStatus.signedIn} disabled={syncAuthBusy || syncAccountStatus.signInPending} onclick={() => toggleSyncAuth(syncAccountStatus?.signedIn === true)}>
              {syncAccountStatus.signedIn ? 'Sign out' : 'Sign in…'}
            </button>
          </div>
        {/if}
      {:else}
        {#if accountReplication}<p><strong>Pilot:</strong> use disposable vaults only. Hidden folders and files over 256 KiB aren’t supported.</p>{/if}
        {#if syncAccountStatus.error}<p role="status">{syncAccountStatus.error}</p>{/if}
        <SyncOnboarding account={syncAccountStatus.signedIn ? { label: 'Writeback account' } : null}
          allowExistingFolder={false} copyOnly={!accountReplication}
          activeVault={accountReplication && workspaceInfo.kind === 'folder' && !accountEnrollment ? workspaceInfo : null}
          onCreate={accountReplication ? async ({source, name}, signal) => {
            if (signal.aborted) throw new DOMException('Action cancelled.', 'AbortError');
            if ((await Promise.all(bufferIds().map(flush))).includes(false)) throw new SyncOnboardingError('Save pending edits before setting up sync.');
            if (signal.aborted) throw new DOMException('Action cancelled.', 'AbortError');
            await syncNative.enrollUpload(source.root, name);
            await refreshAccountEnrollment(source.root);
          } : undefined}
          onSignIn={async signal => {
            syncAccountStatus = await syncNative.signIn(signal);
            if (!syncAccountStatus.signedIn) throw new SyncOnboardingError('Writeback could not complete sign-in. Try again.');
          }} onSignOut={async () => {
            try { syncAccountStatus = await syncNative.signOut(); }
            catch (error) { syncAccountStatus = await syncNative.status(); throw error; }
          }} onListVaults={syncNative.list} onChooseFolder={syncNative.chooseParent}
          onDownload={(request, signal) => syncNative.downloadCopy(request, signal, accountReplication)}
          onOpenDownloaded={accountReplication ? root => openWorkspace(false, root) : undefined} />
      {/if}
    {/snippet}
    {#snippet aiPanel()}
      <AiSettingsPanel current={aiSettings} keySet={!!aiSessionKey || aiSavedKey} savedOnDevice={aiSavedKey} {mod} issue={aiIssue}
        profileFor={provider => readAiProfile(layoutKey, provider)} onApply={applyAiSettings} onTest={testAiSettings} onCopilotStatus={setAiCopilotStatus} />
    {/snippet}
  </Settings>
{/if}

{#if noteMenu}
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions (modal menu owns backdrop dismissal and keys) -->
  <dialog class="note-menu frosted" bind:this={noteMenuDialog} use:dismissBackdrop={dismissNoteMenu} aria-label="Context menu"
    oncancel={(event) => { event.preventDefault(); dismissNoteMenu(); }}
    onkeydown={noteMenuKeys}>
    <div role="menu" aria-label="Actions">
      {#each noteMenu.items as action}
        {#if action}
          {#if action.checked === undefined}
            <button role="menuitem" class:danger={action.danger} onclick={() => chooseNoteMenuItem(action)}>{action.label}</button>
          {:else}
            <button role="menuitemradio" aria-checked={action.checked} onclick={() => chooseNoteMenuItem(action)}>
              <span class="sort-menu-check" aria-hidden="true">{#if action.checked}<Check size={14} />{/if}</span>{action.label}
            </button>
          {/if}
        {:else}
          <hr />
        {/if}
      {/each}
    </div>
  </dialog>
{/if}

{#if filesVisible}
  <FilePicker relativeTo={active || null} onClose={closeFiles} onOpen={(note) => { closeFiles(); void acceptFile(note); }} />
{/if}

{#if picker}
  <dialog class="picker legible" bind:this={pickerDialog} use:dismissBackdrop={dismissPicker} aria-label={picker === 'template' ? 'Insert template' : picker === 'embed' ? 'Insert embed' : noteInsertionPicker ? 'Insert wikilink' : picker === 'open-new' ? 'Quick open in new tab' : 'Quick open'} oncancel={(event) => { event.preventDefault(); dismissPicker(); }}>
      <div class="picker-input"><Search size={18} /><input aria-label={picker === 'template' ? 'Find a template' : 'Find a note'} bind:this={pickerInput} bind:value={query} placeholder={picker === 'template' ? 'Find a template to insert…' : picker === 'embed' ? 'Find a note or file to embed…' : noteInsertionPicker ? 'Find a note to link…' : 'Find a note…'} oninput={() => choice = 0} onkeydown={pickerKey} aria-controls="picker-items" /><button class="icon-button" aria-label="Close picker" onclick={dismissPicker}><X size={16} /></button></div>
      <div class="picker-items" id="picker-items">
        {#each results as item, i (JSON.stringify([item.note.id, item.alias]))}
          {@const note = item.note}
          <button id={`choice-${i}`} class:current={i === choice} onclick={(event) => choose(item, mod === '⌘' ? event.metaKey : event.ctrlKey)} onfocus={() => choice = i} onkeydown={pickerKey}>
            {#if picker === 'template'}{@const inner = parentPath(note.path!).slice(templateFolder(fileLocations).length + 1)}<span class="template-thumb"><GalleryAttachment path={note.path!} modifiedMs={note.modifiedMs} read={readGalleryAttachment} compact /></span><span>{note.title}</span>{#if inner}<small title={note.path}>{inner}</small>{/if}
            {:else if item.alias}<CornerDownRight size={15} /><span>{item.alias}</span><small title={vaultPath(note)}>{vaultPath(note) ?? note.title}</small>
            {:else}<FileText size={15} /><span>{note.title}</span><small title={vaultPath(note)}>{vaultPath(note) ?? note.group}</small>{/if}
          </button>
        {:else}
          {#if picker !== 'template'}<p>No matching notes.</p>
          {:else if query.trim()}<p>No matching templates.</p>
          {:else}<p>No templates in {templateFolder(fileLocations)} yet. Save a whiteboard as a template to reuse it here, or choose another folder in Settings.</p>{/if}
        {/each}
      </div>
      {#if picker === 'template' && activeBoard?.items.length}
        <div class="picker-footer"><button type="button" onclick={() => requestTemplate()}><Plus size={15} /><span>Save this whiteboard as a template…</span><kbd>{alt} Shift T</kbd></button></div>
      {/if}
  </dialog>
{/if}
