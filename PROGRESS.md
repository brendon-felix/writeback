# Writeback: first capture-to-resume slice

## Goal
One cross-platform Tauri notes workspace, using synthetic Markdown only. Capture an untitled thought, save it durably, reopen and link it from a hub, then resume the hub at its last context. Include single-buffer Source/Live Preview and initial Vim input.

## Done
- Added the shared Svelte shell, vertical note tabs, grouped file navigation, quick-open and link pickers, companion-inspired tokens, light/dark styling, and a standalone capture window (`src/`).
- Added local preview workspace and fixture notes, atomic writes, stale-revision checks, and the native capture shortcut with Wayland fallback and macOS external focus restoration (`src-tauri/`, `fixtures/`).
- Added one CodeMirror document per note with source/live views, construct-level reveal, clickable task widgets, wiki links, initial fenced-code highlighting, Vim and caret/scroll restoration (`src/editor.ts`, `src/preview.ts`).
- Verified the actual macOS webview with native input and screenshots: invoke Capture from Finder, save, return to Finder, insert the capture link into a hub, and inspect the saved Markdown. Frontend and Rust tests pass locally. CI configuration covers macOS, Windows, and Linux builds; Windows/Linux runtime checks are not complete.

- Reworked window chrome against Subthread’s actual shell: inset frosted sidebar, mounted sliding dock and hover drawer, transparent native title bar with continuous 29pt corners, and feathered scroll edge. Checked the macOS window visually.

## Next
- Test real IME compositions and screen-reader workflows on macOS and Windows, exercise Windows/Linux capture, and benchmark large notes/startup. Check keyboard focus, picker announcements and reduced-transparency behavior.
- Expand from the synthetic workspace to user-created workspaces. Add Today, templates, a Resume surface, full file/search/backlink flows and the Arrowhead-inspired Vim preset.
- Add rendered tables, TeX, Mermaid, local media and attachment behaviors; add stable suite deep links and finish file conflict/recovery checks.

## Decisions
- Arrowhead is read-only reference; no personal notes in fixtures. No native glass bridge, migrations, plugins, sync or mobile client.
- Companion-inspired UI rather than OS-specific visual identity. Tauri uses the system WebView; CI builds do not stand in for real runtime checks.
