# Writeback: first capture-to-resume slice

## Arrowhead sync blockers — in progress

Goal: live encrypted sync of the real vault (1,856 visible files, 89 MiB, 73 files over 254 KiB, none over 8 MiB, 5 non-ASCII paths) from the installed app, on macOS and Linux first, then Windows, with a core Android can reuse. Test on a copy; Arrowhead stays on Obsidian Sync until acceptance passes. `.obsidian` and all other hidden entries stay local.

- Done: a stale cursor retires the rejected attempt, pulls and retries (`b37c03f`). `install.nu` builds in the sync settings (`45fbf59`). The server runs as `writeback-sync.service` on fermi with daily same-disk snapshots.
- Done: hidden entries no longer block deletes and renames; NFC Unicode paths sync; folder, case-only and unproven renames converge, falling back to a put followed by a delete. Covered by `ordinary_vault_changes_converge_beside_hidden_entries_and_unicode_names`, against a fake remote only.
- Next, large files: encrypted chunks up to 8 MiB per file. Upload every chunk before the revision that names it (the Self-hosted LiveSync ordering), authenticate chunk order and completeness in the sealed manifest, keep v1 envelopes readable, and collect unreferenced chunks on the server (schema v7). Raise the 64 MiB scan and 4,096 entry limits.
- Next, speed: `outgoing` rereads and fsyncs every file each tick and uploads one file per tick. Skip unchanged files by size, mtime, ctime and inode, keep a periodic full scan, and upload several files per tick.
- Next, setup: remove the marker-file requirement and the disposable-data wording in `sync_encrypted_desktop.rs` and `EncryptedSyncSetup.svelte`, only after the items above pass.
- Then: two-device acceptance on a copy of Arrowhead, off-host backups, and Windows file application and key storage.
- Known: some `sync_replica` tests fail intermittently in parallel with a journal lock error, also before these changes. Use `--test-threads=1`.

## Encrypted sync candidate — not released

- The gated native desktop flow now creates or resumes an encrypted vault, reveals the recovery code only in a native dialog, and recovers into a new private staging folder. Recovery pulls one pinned snapshot without uploading, then publishes without overwriting an existing folder. Local enrollment must explicitly finish replica initialization before the timer can sync. The encrypted build disables the plaintext account catalog, download, enrollment and recovery paths.
- Build only for disposable tests with `WRITEBACK_SYNC_ENCRYPTED_PILOT=1` and the staging OAuth client and HTTPS API origin pinned at build time. For creation, open a synthetic folder containing an empty `.writeback-sync-encrypted-pilot` file. Recovery is available from Settings even without a vault open. It requires the same signed-in account and a code saved from another device. If a vault is open, choose a parent outside it; the recovered copy is published to a new `Writeback Recovered …` folder. Never put recovery codes in chat, logs, vault files, or test artifacts.
- Replica limits are about 254 KiB per visible file, 4,096 entries and 64 MiB total. Ambiguous changes and conflicting revisions stop rather than overwrite local data. Byte-identical single-file renames now have durable no-replace application and exact replay; isolated two-replica tests pass. Live rename convergence, larger attachments and encrypted history recovery are not release-ready. The sync status menu offers a native **Resolve note conflict… → Keep Both** flow for divergent edits to an already-synced Markdown note. It saves the local version as a new sibling before applying the authenticated incoming version at the original path. It does not resolve a stale outbox, deletions, or rename conflicts. Two-replica and interrupted-apply tests pass; live acceptance remains outstanding. The plaintext pilot is not converted or upgraded by this build.
- An isolated, owner-allowlisted staging service is available at `https://fermi.tail0d3a19.ts.net:9444` (loopback `3198`, transient `writeback-sync-encrypted-candidate.service`, 48-hour service limit). A fresh schema 6 journal passed SQLite and anonymous-denial checks. Stop only that unit and remove only the `9444` Serve endpoint to tear it down. The live plaintext pilot on `9443` is unchanged.
- macOS test build `4fcf16f`: 155 Rust library tests passed. On `turing`, browser sign-in, explicit enrollment of a fresh synthetic vault, initial encrypted upload, normal quit/relaunch followed by an edit without re-sign-in, an outgoing rename, and an edit during a scoped HTTPS outage followed by retry all passed. Candidate stored four revisions under one opaque object and zero plaintext vaults. This exercises use of saved sign-in and the vault key after app restart in the ad-hoc candidate; it is not a signed build or device reboot test.
- The disposable cutover/rollback regression test passes: it checks an independent legacy backup, import into a fresh vault, pull-only replica, rollback of an edit/rename/deletion, attachment bytes, and isolation of `.obsidian` settings from Writeback state. It uses a test journal, not live Obsidian Sync or a live two-device cutover.
- Next: verify live macOS↔Linux recovery and convergence against the isolated candidate. Test divergent edits and an explicit resolution that preserves both copies, deletion/history recovery, and a rollback drill. The Mac still has no valid Developer ID signing identity; the Account Holder must install one before an artifact can be signed, notarized and verified. Arrowhead stays on Obsidian Sync.

## Private Writeback Sync milestone

- `feeaa9c` and `bdfe3f3` are the currently installed styling/localhost-preview baseline, not a production build.
- The v2 account catalog, bounded revision journal, and crash-safe apply primitive are separate from the unauthenticated localhost preview. Discover setup under **Settings → Sync**. See `docs/sync-private-pilot.md`.
- Live AuthKit staging sign-in and the vault catalog passed from a native macOS build against the owner-allowlisted service on fermi over Tailscale HTTPS. The exact loopback callback fix is `241fe98`. Staging is synthetic only.
- The macOS/Linux replica has native enrollment and a timer-driven status control when built with `WRITEBACK_SYNC_PILOT=1`. Second-device enrollment publishes the picture of the remote files and corresponding cursor/bases together. It does not merge into existing folders. See `src-tauri/SYNC-REPLICA.md` for limitations; ordinary builds remain gated.
- The pilot now journals outgoing deletes with CAS and retry receipts, stops on ambiguous moves, and offers remote deleted-item history, preview and confirmed append-only restore from the enrolled vault’s status control.
- Live synthetic test passed: uploaded from macOS `turing`, separately signed in on Linux `fermi` through Zen via an SSH loopback forward, downloaded into a new folder, opened it from setup, and matched file hashes after edits in both directions. An edit made while the Linux app was suspended synced after resume; divergent edits on the same note retained both versions. This does not yet verify restart, network loss, persistent Linux secure storage, interactive conflict resolution, or restore on real devices.
- Added resumable upload and bounded immutable chunk reads up to 8 MiB, plus incoming byte-identical single-file moves. These are tested locally, not deployed to the live pilot yet. Large-file recovery preview (`d6eaae2`) uses exact revision metadata and complete immutable chunks. Transactional server path reservation (`b6607b0`) passed 17 server tests; outgoing client move handling remains under review. A pre-upgrade online snapshot of the five-revision synthetic pilot passed integrity and foreign-key checks; the live service was not restarted. The standalone `sync-crypto/` library is not enabled in the app and the service still receives plaintext.
- Next: finish and verify those paths, rehearse recovery and migration with synthetic vaults, and run a Developer ID–signed, notarized release. The [release verifier](docs/macos-release.md) correctly rejected the installed ad-hoc app on `turing`; no valid Developer ID signing identity was found there. Keep Obsidian Sync on the personal vault until release checks pass.
- Verification: `npm run check`, 117 desktop library tests, 13 server tests, and 7 standalone encryption tests passed on Linux; the previous full frontend run passed 499 tests, and 26 focused frontend tests passed after the onboarding change. Linux credential persistence failed in the isolated test session. A SQLite online backup of the live synthetic journal passed integrity checks; application-level restore is still unverified.

## Goal
One cross-platform Tauri notes workspace, using synthetic Markdown only. Capture an untitled thought, save it durably, reopen and link it from a hub, then resume the hub at its last context. Include single-buffer Source/Live Preview and initial Vim input.

## Done
- Added the shared Svelte shell, vertical note tabs, grouped file navigation, quick-open and link pickers, companion-inspired tokens, light/dark styling, and a standalone capture window (`src/`).
- Added local preview workspace and fixture notes, atomic writes, stale-revision checks, and the native capture shortcut with Wayland fallback and macOS external focus restoration (`src-tauri/`, `fixtures/`).
- Added one CodeMirror document per note with source/live views, construct-level reveal, clickable task widgets, wiki links, initial fenced-code highlighting, Vim and caret/scroll restoration (`src/editor.ts`, `src/preview.ts`).
- Passed the full native macOS acceptance flow twice consecutively using `scripts/macos-smoke.swift` against the signed, isolated release bundle. The script asserts global capture from Finder, unchanged draft recovery, focus return, exact Markdown bytes, Quick Open, a persisted wikilink, click-through, Vim edits, identical bytes through Source/Live toggles, and the same hub/caret line/viewport after switching notes and relaunching. README has the commands.
- Fixed the immediate-quit autosave race found during the smoke test. macOS Quit now waits for pending Markdown saves; Windows/Linux window close uses the same flush path. Reproduced the missing edit before the fix and verified the edit on disk after `⌘Q` with the fix.
- Matched Subthread’s layering: one window backdrop behind the editor and transparent outer dock; the inner panel retains its inset rounding and frost. Checked the actual macOS window. Added right-click note/tab/link actions, direct link activation, new-capture and tab-cycle shortcuts.
- Six frontend tests and two Rust tests pass on macOS; signed Mac bundle builds. GitHub Actions run `48667138075` passed macOS, Windows, and Ubuntu. Windows/Linux native runtime is a separate open check.

- Added Open File for local Markdown and text: folder-scoped fuzzy search, relative and home paths, native chooser, and OS file associations. Files are edited in place with revision checks. The native macOS build was exercised with cold and warm file-open events, fuzzy results, `../` paths, and the OS chooser.

- Matched the companion apps’ shared keyboard shortcuts, including Search All (`⌘⇧F` / `Ctrl+Shift+F`), in-note find, settings, tab cycling, and Focus Mode. Workspace search covers managed notes, captures, opened files, and unsaved buffers; it does not scan arbitrary folders. Verified search-to-line navigation, settings, undo/redo, and native fullscreen, minimize, and close on macOS.

- Replaced the separate capture window and global shortcut with New Note in the existing window. Legacy captures remain readable. The focused macOS smoke test passes create → type → save → close tab → reopen; the full smoke still intermittently reports a viewport mismatch on tab return or relaunch.

- Added up to four split panes, edge/center previews for sidebar drags, split controls, keyboard/pointer resizing, and layout restoration. Each visible note has one mounted editor, retained across layout changes. Checked split geometry, focus, exact Markdown autosave, collapse, swap and restoration in macOS WebKit with mock IPC; 70 frontend and 9 Rust tests pass. Both signed macOS bundles build. Focused native New Note smoke passes; the full native smoke still reports the known viewport mismatch on tab return.

- Added explicit **Open Folder as Vault** onboarding and switching. Nested Markdown stays in place, new notes use non-clobbering Untitled filenames at the root, and Quick Open and search use the selected folder. Vault selection and per-vault layouts survive restarts. Existing Preview workspace data remains opt-in and separate. Verified with synthetic Rust fixtures, mock-IPC WebKit workflows, and `scripts/macos-smoke.swift --vault-only` against an isolated signed bundle and real temporary folder picker.

- Added offline LaTeX, sanitized HTML, thematic rules, pipe tables, highlights, tags, comments, footnotes, foldable callouts, reference/block links, and vault-local raster attachments to Live Preview. Obsidian’s documented Markdown features are tracked in `docs/markdown-compatibility.md`; rich WebKit smoke and parser/DOM tests cover source preservation and interactions.

- Replaced the flat vault list with an expandable folder tree, named note and folder creation, rename/move via action menu or drag, and recoverable trash. Path-derived note IDs are remapped without replacing open editors. WebKit and Firefox mock-IPC vault smokes cover navigation, moves, blocked saves, trash, and restoration. Rust tests use temporary folders. The signed, isolated macOS `scripts/macos-smoke.swift --vault-only` run verified the actual folder tree, nested image preview, creation and rename on disk, recoverable folder removal, exact saves, and relaunch.

- Added read-only note, heading, and block embeds with bounded previews, shared link styling, numbered inline footnotes, and Minimal-style dark-mode `#invert` for raster and sanitized SVG images. Tests use synthetic notes and cover source preservation. See `docs/markdown-compatibility.md` for the remaining limits.

- Added PDF page previews, audio/video playback, JSON Canvas shape previews, query fences, Mermaid diagrams, and depth-bounded nested note embeds. See the compatibility inventory for codec, query, and remote-content limits; the `extended-embeds.js` and native temporary-vault smokes cover the delivered cases.

- Added attachment paste, editor file drops, and an Insert Attachment picker for files saved directly into the active vault. New copies use the vault root, preserve bytes, and never overwrite another file. Existing files are embedded in place; undo edits Markdown without removing disk files. The signed macOS temporary-vault smoke verified Finder clipboard files, raw image data, a native AppKit drag, and a file added directly on disk. The WebKit attachment smoke also checks DOM drops and undo.

- Added session-local Back/Forward note history with Subthread’s glass pill beside the breadcrumbs. History tracks heading jumps and search destinations, follows vault renames, and preserves drafts and undo through the existing note-opening path. The Firefox `scripts/note-history.js` smoke covers branching, same-note heading jumps, and save failure/retry.

- Added a vault Gallery with Markdown excerpts and miniature folder previews. Navigation is animation-free; the Gallery uses the shared window breadcrumb, and Back/Forward includes individual folders and notes. Firefox mock-IPC smokes (`scripts/vault-gallery.js` and `scripts/note-history.js`), `npm run check`, 152 frontend tests, and `npm run build` pass; desktop WebView verification of Gallery is still open.

- Added Obsidian-style vault tree selection (Alt/Option-click, Shift ranges, keyboard selection, and Vim Visual mode), selection-aware menus, group open/move/drag/Trash, and one confirmation for recoverable group Trash. `scripts/vault-multiselect.js` tests preflight, save failures, drag, and recovery from a partial move with mock IPC; no desktop native verification yet.

- Added dedicated vault attachment tabs. PDF.js supplies the scrollable PDF viewer; images support fit and zoom. Embeds can open their files in tabs, attachment renames rewrite supported incoming Markdown/wiki links across the vault, and paste/drop/import ask for names before copying. Covered with Rust temporary-vault tests and `scripts/attachment-tabs.js` and `scripts/attachments.js` Firefox smoke tests.

- Added Live Preview editing for top-level Markdown tables: cell and range selection, row/column handles, context actions, rectangular clipboard editing, and undo. Matched Obsidian 1.15.1 source padding using scratch-note fixtures. Verify with `npm test` and `scripts/table-editing.js`.

- Gave tabs stable identities and independent Back/Forward histories. Gallery folders and cards navigate in the same tab; separate tabs can show separate folders or the same note without sharing history. Current tab views are durable; history is session-local. Verify with `scripts/note-history.js` and `scripts/vault-gallery.js`.

- Audited Obsidian’s configured command palette via two live keyboard walks: 239 entries with a note active, 116 in an empty tab, and 43 further context-gated registry entries. See `docs/obsidian-command-palette.md`.
- Added direct Writeback counterparts for editing, editable-table actions, file and tab management, and Outline / Outgoing Links / bounded Backlinks. The audit records skipped Obsidian-only commands and pending product decisions. Verify with `npm run check`, `npm test`, `cargo test --locked --lib` in `src-tauri`, and `scripts/palette-parity.js`.

- Replaced the flat Settings popup with a Subthread-style, sectioned dialog and a sidebar entry. Editor and Appearance reuse per-workspace preferences; General switches vaults, and Advanced keeps the workspace’s HTML CSS snippet. `scripts/settings.js` covers keyboard navigation, focus restoration, live updates, and persistence across vaults and remounts in Firefox with mock IPC.

- Added Obsidian-style delimiter typing and selection surrounds, caret suggestions for wikilinks, embeds and tags, and Vim surround commands. Checked the backtick sequence against Obsidian 1.15.1. Deleting a generated opener removes its closer; fenced-code deletion preserves the body. Verify with `npm test` and the `scripts/auto-pair.js` and `scripts/caret-completions.js` browser smokes.

- Matched Gallery task markers to Live Preview without making cards interactive, and preserved nested inline formatting and colored highlights in excerpts. Lists and their headings stay together at the preview cutoff: show the whole list, fade a long opening list, or stop before it when enough content precedes it. Verify with `npm test` and the `scripts/gallery-formatting.js` and `scripts/gallery-lists.js` browser smokes.

- Added Gallery card and background context menus using the file tree’s vault actions. Create notes and folders, rename and move items, and send them to recoverable Trash without opening the tree. Verify with `scripts/gallery-vault-actions.js`.

- Bound Command/Ctrl+1–6 to set headings and Command/Ctrl+0 to clear them. The absolute commands share the palette implementation and include both endpoint lines, like Heading Shifter, while preserving Writeback’s Markdown safeguards. Verify with `npm test` and `scripts/heading-shortcuts.js`.

- Added the Obsidian highlight color picker after typing `==`. The editor inserts the chosen emoji inside the existing delimiter pair and preserves plain highlights when the picker is skipped. Verify with `scripts/highlight-colors.js` and `npm test`.

- Gallery cards, file tree items, and vault-backed tabs share drag-and-drop moves. Drop onto a Gallery folder, its empty space, a folder breadcrumb, or a file tree folder; ordinary tab reordering and editor link drops still work. Verify with `scripts/gallery-drag.js` and `scripts/vault-multiselect.js`.

- Added opt-in inline AI completion with Copilot device sign-in and repair, OpenAI, Anthropic, Gemini, Ollama, and llama.cpp adapters. Settings use native approval for note egress, device credential storage, and a separate synthetic test. Editor predictions are inert until accepted, with Markdown styling in Live Preview, exact source insertion, Vim/IME guards, and stale-response checks. See `docs/ai-completion.md` and `scripts/ai-completion.js` (mock IPC). Live service sign-in and desktop credential dialogs remain to be verified.

- Added source-only editing and lazy syntax-highlighted Gallery excerpts for common UTF-8 code, text, and configuration formats. Rust and the frontend share `src/source-formats.json`. `scripts/source-files.js` covers vault and loose-file opening, plain-text fidelity, CRLF saves, and Markdown mode isolation. Gallery folder icons are transparent; attachment thumbnails inherit retained Gallery visibility so the existing viewer doesn't overlap them.

- Added recursive native notifications for the active vault. Files and Gallery reconcile external copies, creates, moves, removals and edits without a reload. Clean open files pick up disk edits; dirty buffers remain open and keep their original save revision. Verify with `cargo test --locked --lib vault_watch::tests` (real filesystem operations) and `scripts/vault-watch.js` (mock IPC through the workspace).

- Added table-style Gallery excerpts and editable grids for CSV, TSV and vault XLSX files. Delimited edits retain unmodified fields and use existing autosave; XLSX edits patch worksheet XML in the original package, keep formulas read-only, and save atomically with a content revision check. Verify with `scripts/spreadsheets.js`, `src/delimited-table.test.ts`, `src/xlsx-table.test.ts`, and `cargo test --locked --lib workbook`.

- Added per-vault **Files and links** defaults for new notes and attachments, with conditional path fields and vault folder suggestions. Explicit note destinations and existing attachments stay in place. Verified with the `settings.js`, `missing-links.js`, and `attachments.js` Firefox smoke scripts, `npm run check`, `npm test`, `npm run build`, and `cargo test --locked`.

- Added per-vault **Deleted files** routing to system Trash or vault `.trash`, including batch operations. Legacy `.writeback-trash` entries remain on disk. Verified settings and Trash flows in Firefox with mock IPC, native vault trash and isolated Linux system Trash in Rust, and a Windows cross-target compile check.

- Added built-in **Quick Archive**, modeled on the Obsidian plugin. It moves any visible regular vault file into a configurable folder, updates supported links, and advances within the original folder using File Tree ordering. Verified with `scripts/quick-archive.js` in Firefox and the Rust `quick_archive` test using a temporary vault.

- Added the opt-in localhost sync preview for marked synthetic vaults (`docs/sync.md`): separate Rust/SQLite journal, two-way replication, Markdown three-way merge and conflict copies, live status controls, activity, deleted-file restore, checkpoints, usage, and excluded folders. The Rust integration test runs two independent replicas against the HTTP service.

## Next
- Before using sync with real vaults, add authenticated enrollment, end-to-end encryption, durable per-file application/recovery, incremental transfer, and real multi-device acceptance tests.
- Test real IME compositions and screen-reader workflows on macOS and Windows, exercise Windows/Linux note creation, and benchmark large notes/startup. Check keyboard focus, picker announcements and reduced-transparency behavior.
- Build on folder vaults with Today, templates, a Resume surface, link updates for folder renames/moves and backlink flows, and the Arrowhead-inspired Vim preset.
- Build richer Markdown workflows beyond the extension syntax, including richer properties/tags. Add stable suite deep links and finish file conflict/recovery checks.

## Decisions
- Arrowhead is read-only reference; no personal notes in fixtures. No native glass bridge, migrations, plugins, production sync or mobile client.
- Companion-inspired UI rather than OS-specific visual identity. Tauri uses the system WebView; CI builds do not stand in for real runtime checks.
