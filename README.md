# Writeback

A cross-platform notes workspace for putting a thought somewhere reliable and picking it up again later. The first preview focuses on quick note creation, course/project context, and Vim-friendly Markdown Live Preview.

## Run locally

Install Node 22+, Rust stable, and the [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
npm ci
npm run tauri -- dev
```

Markdown remains plain text on disk. App chrome uses one shared UI; Tauri provides the system WebView and native desktop integration.

## Install from source

With [Nushell](https://www.nushell.sh/) and the same build prerequisites, run:

```sh
nu install.nu
```

This builds the current checkout in release mode. On macOS, it installs to `~/Applications/Writeback.app` or updates an existing `/Applications/Writeback.app`. On Linux, it installs `~/.local/bin/writeback`. On Windows, it installs `%LOCALAPPDATA%\Programs\Writeback\Writeback.exe` and adds a Start Menu shortcut.

Pass `--offline` to reuse installed npm dependencies and cached Cargo crates, or `--open` on macOS to launch after installation. Quit Writeback before upgrading on macOS or Windows.

## Open a folder as a vault

Choose **Open Folder as Vault…** on the welcome screen, or press `⌘⌥O` / `Ctrl+Alt+O`. Choose any existing notes folder, including an Obsidian vault. Writeback opens nested `.md` and `.markdown` files in place; it does not copy files, read Obsidian plugins, or change `.obsidian` settings. Hidden folders and symlinks are skipped.

- The sidebar shows nested folders, including empty ones, and the actual Markdown filenames. Click a folder to expand it; the tree reveals a note’s parent folders when you open it. Right-click a row or press **Shift+F10** to open its native context menu.
- **New note** creates `Untitled.md`, or `Untitled 2.md` and so on without overwriting. In **Settings → Files and links**, choose the vault root (the default), the current file’s folder, or a specific vault-relative folder. **New note here…** still uses the folder you explicitly chose.
- **Sidebar:** Switch between **Tabs** (open notes) and **Files** (the vault tree and other files). Only one sidebar view is shown at a time, and your choice is remembered per workspace.
- **Gallery:** Click a folder or the vault name in the breadcrumb, or right-click a folder in the file tree and choose **Open in Gallery**, to browse it in the current tab. You can also use **Gallery** in the sidebar or **Open Vault Gallery** in the command palette. Markdown and plain text cards show excerpts; source code cards show a syntax-highlighted excerpt when a parser is available. Supported images, PDFs, Canvas files, and media have file cards with visible filenames; audio and unavailable thumbnails show a file-type tile. Folder cards show items filed one behind another, seen from the front and above, with miniature previews of recently modified files, including attachments, with the newest in front. Subfolders fill any remaining places as tabbed file folders. Items rest bunched together; hover over a folder, or focus it with the keyboard, to spread them out and read their names. Card contents are slightly dimmed until you hover over, focus or select a card. Fuller folders have deeper stacks, growing with the logarithm of the item count up to eight layers. Cards open in the same tab, and **Up one level** returns to the parent folder. Different tabs can show different Gallery folders.
- **Whiteboards:** Press `⌘⇧N` / `Ctrl+Shift+N`, or choose **New whiteboard** in a new tab. Drag to draw, or just start typing to add text at the pointer. Click text to edit it or drag across it to select, press `Esc` to finish, and scroll to pan. `Enter` continues a list, and `Tab` / `Shift+Tab` indent and outdent. Text boxes left empty are removed. Style text with Markdown: `#` to `######` headings for size, `**bold**`, `*italic*`, `~~strikethrough~~`, `` `code` ``, `==highlight==`, bullets, and task boxes. `==🔴 text==` and the other colour emoji pick a highlight colour. Web links, `[[note links]]`, and `#tags` open with a click, and task boxes tick with a click. Code blocks, `$inline$` and `$$block$$` LaTeX, Mermaid diagrams, tables, quotes, callouts, and numbered lists look as they do in notes. The syntax shows only while you edit. Put `![[file]]` or `![label](file)` on its own line to embed an image, PDF, media file, Canvas, note, or text file; drop, paste, and **Insert Embed** also work. Notes and text files size to their content, and images accept `|300` or `|300x200`. Drag an embed to move it, click it to edit its source, or `⌘`-click / `Ctrl`-click to open the file. Use **Select**, or `Shift`-drag with any tool, to select items; drag to move them, `⌘D` / `Ctrl+D` to duplicate, and `Delete` to remove. Drag the handles around a selection to resize it; hold `Shift` to keep its proportions. **Erase** removes whole strokes, lines, and shapes. The colour and thickness buttons apply to new items, or change the selection. Hold `Option` / `Alt` while drawing for a straight line. **Shape** draws rectangles, rounded rectangles, ellipses, diamonds, and triangles, outlined or filled; hold `Shift` after you start dragging for equal sides, or `Option` / `Alt` to draw from the centre. **Line** draws straight, elbow, or curved lines with an arrow at either end. Start or finish on the edge of a shape, text, or embed to attach the line, and it follows when that item moves or resizes. Select a line to drag its nodes, drag a small middle handle to add one, and double-click a node or press `Delete` to remove it. The grid button (`⌘'` / `Ctrl+'`) shows a square or isometric grid whose spacing adapts to the zoom, turns snapping on or off (`⌘⇧'` / `Ctrl+Shift+'`), and limits straight lines to 90°, 45°, 15°, or isometric angles. Hold `⌘` / `Ctrl` while dragging to ignore snapping. Pinch, `⌘`-scroll / `Ctrl`-scroll, or press `⌘+` / `⌘−` (`Ctrl` on Windows and Linux) to zoom, and `⌘0` / `Ctrl+0` for actual size; click the percentage at actual size to fit the whole board. Boards open zoomed to fit. The first stroke or character creates `Untitled whiteboard.board.svg` in your new-note folder, and changes save automatically. Boards are ordinary SVG pictures with their editable strokes and text stored inside, so other apps can show them. Gallery, and notes that embed them, show them in light or dark colours to match the app. If another app removes that data, Writeback shows the file as a picture and does not overwrite it.
- **Spreadsheets:** CSV and TSV files open in an editable table, with a Source toggle and normal autosave. XLSX workbooks in the vault open in a worksheet grid; switch visible sheets, edit cells, and use **Save workbook** (or `⌘S` / `Ctrl+S`). Gallery shows a small table preview for all three formats. XLSX saves preserve unedited workbook parts and check for disk conflicts. The grid displays stored values and cached formula results; it does not edit or recalculate formulas, reproduce all Excel formatting, or edit protected sheets. XLSX packages are limited to 8 MiB on disk and 32 MiB expanded.
- **Sort order:** Use the up/down arrows above the vault file tree or beside the Gallery item count. Each view remembers its own order per vault: file name, modified time, or created time, in either direction. Folders stay ahead of notes and sort by name; notes without a creation timestamp come last when sorting by created time.
- **Focus file tree:** `⌘⇧E` / `Ctrl+Shift+E` reveals the **Files** view and focuses the active vault note (or the root). Press it again, or press `Esc`, to return to the editor. Arrow keys and `Enter` work without Vim mode.
- **Select files and folders:** `Option`-click (`Alt`-click on Windows/Linux) adds or removes individual rows. `Shift`-click or `Shift` + `↑`/`↓` selects a range of visible rows. With the tree focused, `Space` toggles the focused row, `⌘A` / `Ctrl+A` selects all visible rows, and `Esc` clears the selection. Right-click a selected row or press `Shift+F10` to move the items to a folder or send them to recoverable Trash. `Delete` (also `Backspace` on macOS) opens the Trash confirmation.
- **Drag and drop:** Drop a file, folder, or selected group onto a folder or the vault root to move it. Hover over a collapsed destination to open it. Drop selected files into an open vault note to embed attachments in place or insert links to Markdown notes. Folder rows are ignored when dropping into a note, and one Undo removes the whole insertion.
- **Vim file tree:** Press `v` or `V` to start a Visual range at the focused row; move with `j` / `k` or other tree motions, then use the context menu or `Delete` on the range. Press `v` again to stop extending, or `Esc` to clear. `j` / `k` move down/up (counts work, e.g. `3j`); `h` collapses the selected folder or its nearest open parent; `l` expands a folder or moves to its first child. `-` moves to the parent without collapsing it, `{` / `}` jump between folders, `gg` / `G` go to the first/last row, and `Ctrl+U` / `Ctrl+D` move a half page. `Enter` opens the selected note in the current tab; `t` opens it in a new tab.
- The file tree, internal links, Quick Open, and Search All Notes normally reuse the current tab. **Cmd-click** (macOS), **Ctrl-click** (Windows/Linux), or choose **Open in new tab** from a note’s context menu to keep the current tab. In Quick Open and search, you can also hold Cmd/Ctrl while pressing Enter. An already-open destination is activated instead of duplicated.
- Right-click an open tab (or use Shift+F10) and choose **Pin tab** to keep it around. Navigation won’t replace a pinned tab. Unpinned note tabs close after 12 hours out of view, including across restarts. Writeback skips tabs with pending or failed saves or unsaved edits. This only closes the tab: reopen its note from the file tree, search, Quick Open, or Recent notes when listed there.
- The header shows the vault-relative file path. Click the vault name or any folder in the path to reveal it in **Files** without switching notes. Click the filename or press **F2** to rename a note or attachment. You can also rename items from the vault tree or an attachment’s context menu. Attachment renames update links and embeds across the vault; note renames do the same by default unless you uncheck **Update links to this note**. Moving files or renaming folders does not rewrite links. Writeback saves pending edits first and does not overwrite existing items.
- **Quick Archive:** Set **Settings → Files and links → Quick Archive folder**, then run **Quick Archive** from the command palette or a file’s context menu. It moves the file without overwriting anything and updates supported links. If you’re viewing the file, Quick Archive opens the next file in the original folder using the File Tree sort order, skipping files Writeback can’t show. It wraps to the first file, or shows the original folder if none remain. Archiving a card from the Gallery keeps you in the Gallery. Files without an internal preview can still be archived. Opening one from the file tree, Gallery, search or a link opens it in the system’s default app, without adding a tab.
- **Move to Trash…** asks for confirmation, then moves the selected files or folders to the destination chosen in **Settings → Files and links → Deleted files**. The default is your operating system’s Trash or Recycle Bin. Choose **Move to vault trash (.trash)** to recover items from the hidden `.trash` folder inside the vault instead. **Show Vault Trash in File Manager** opens that folder; files previously trashed to `.writeback-trash` are left there.
- **Quick Open** finds notes by name or vault-relative path. **Search All Notes** searches their contents and includes unsaved edits. Use **Refresh files** in the vault root’s actions to pick up notes and folders changed outside Writeback.
- The selected vault reopens on launch. Each vault keeps its own folder expansion and open tabs. Writeback shows one note at a time and restores the last active tab. Opening another vault saves pending edits first; if a save fails, Writeback stays in the current vault.
- You can still open individual files without a vault. Choose **Use Preview Workspace** on the welcome screen or in Settings to use the synthetic samples or return to notes already saved in the separate Preview workspace. Nothing is migrated automatically.

## Try the preview

- Choose **New note** or press `⌘N` / `Ctrl+N` to open a blank Markdown note in a separate tab, or fill the current tab if it’s already on the New Tab launcher. Start typing right away; edits autosave under **Workspace**. The first heading, or first nonblank line, becomes the tab title. Existing files in **Capture** remain available.
- Reopen a note with Quick Open (`⌘P` / `Ctrl+P`). In **Desk Lamp** or **Systems Design**, choose **Insert wikilink** (`⌘⇧K` / `Ctrl+Shift+K`), then choose the note to link. Click a rendered wikilink to follow it, or put the caret inside the markup and press `⌘Enter` / `Ctrl+Enter`. Right-click a sidebar note, tab, or rendered link for note actions.
- Use the button in the editor’s bottom-right corner to switch between **Live Preview** and **Source** without switching documents. To turn Vim on or off, open the command palette and choose **Enable Vim Editing** or **Disable Vim Editing**. In Vim Normal mode, press `:` to find Vim or Writeback commands; choose a suggestion with the arrow keys and press Enter, or type an Ex command directly. Use **#** to toggle line numbers in either mode. They’re off by default, and Writeback remembers your choice. While editing, `Tab` indents one level relative to the line above. Press `Shift+Tab` with the caret hidden to move focus out of the editor. Cycle open tabs with `Option+Tab` / `Option+Shift+Tab` on macOS or `Ctrl+Tab` / `Ctrl+Shift+Tab` elsewhere. On a focused sidebar item, use `j`/`k` to move focus. Writeback remembers active tab, caret, and scroll context locally.
- Press `Esc` or click outside the note content to hide the caret and let Live Preview render attachments and other Markdown at that spot. Press `Enter` or `Tab` to restore the previous position without editing, click text to place the caret there, or use a Vim motion to resume and move in one step.
- Hover near either edge of the editor column and drag the handle to adjust its width. Double-click either handle to restore the default readable width. With the handle focused, use the arrow keys to resize or Enter to reset.

Use the **Back / Forward** arrows beside the breadcrumbs to revisit notes, heading jumps, and Gallery folders in the current tab. Switching tabs leaves both histories unchanged. Opening a different destination after going back clears only that tab’s forward history. Each tab’s current view is restored on relaunch; its Back/Forward history lasts for the session.

### Settings

Open **Settings** from the sidebar, the command palette, or `⌘,` / `Ctrl+,`. **General** shows the current workspace and lets you switch vaults. **Editor** and **Appearance** control Live Preview, Vim, line numbers, spellcheck, Properties, text size, and readable width. These preferences are saved per workspace; **Image background blending** in **Appearance** is app-wide and on by default. Focus Mode is temporary. Press `?` outside text fields to open **Shortcuts** directly. **Advanced** holds the workspace’s HTML CSS snippet.

### AI completion

In **Settings → AI completion**, choose **On request** or **As you type**. Writeback supports GitHub Copilot, OpenAI, Anthropic, Google Gemini, Ollama (local or remote), and llama.cpp/OpenAI-compatible servers. Request with `⌘⇧Enter` / `Ctrl+Shift+Enter`, accept with `Tab`, or dismiss with `Esc`. Suggestions are off by default and the first time you enable a destination, Writeback asks before sending note text. See [AI completion setup and troubleshooting](docs/ai-completion.md) for Copilot sign-in, API keys, and local models.

### Keyboard shortcuts

- **Command palette:** Press `⌘K` / `Ctrl+K` anywhere in the workspace, with Vim on or off. Use `↑` / `↓` to select an action, `Enter` to run it, or `Esc` to return to what you were doing. In Vim Normal or Visual mode, `:` opens the same palette with Ex commands enabled: type `w` to save, enter a full Ex expression, or search for a Writeback action like **Insert Wikilink** or **Add File Property**. **Insert Markdown Link** selects the placeholder label, or the URL placeholder if you selected text first. **Add Alias** appends to the note’s existing `aliases` list. The palette also includes Markdown formatting and insertions, note navigation (outline, outgoing links, and a bounded backlinks scan), file actions, editor preferences, and tab history. Open it from an editable table cell for row and column actions. See the [Obsidian palette audit](docs/obsidian-command-palette.md) for what carries over and what is still undecided.

- **Search all notes:** `⌘⇧F` / `Ctrl+Shift+F` opens search in the main panel, covering workspace notes, captures, and files opened in Writeback, including unsaved edits. Show results as a list or a Gallery of cards; matches are highlighted in both. Choose a result to jump to its line, use **Back** to return to the search, or press `Esc` to leave it. It does not scan other folders. `⌘F` / `Ctrl+F` finds in the current note; `⌘G` / `Ctrl+G` and their Shift variants move between matches.
- **Search filters and sorting:** Words match independently; use `"exact phrase"`, `OR`, `-exclude`, parentheses, and `/regex/` to refine them. The filter button inserts `file:`, `path:`, `content:`, `tag:`, `line:`, `block:`, `section:`, `task:`, `task-todo:`, `task-done:`, and `[property:value]`. Properties also accept `null`, `<`, and `>`. Use **Match case**, or `match-case:` and `ignore-case:` for one term. Sort by relevance, file name, modified time, or created time. Regular expressions use Rust syntax, so lookaround and backreferences aren’t available.
- **Workspace:** `⌘,` / `Ctrl+,` opens Settings; `?` opens the Shortcuts section directly. `Ctrl+Tab` and `Ctrl+Shift+Tab` cycle tabs, with `Option+Tab` aliases on macOS. `⌘⌥F` / `Ctrl+Alt+F` toggles Focus Mode; `⌘B` / `Ctrl+B` toggles the sidebar. `⌘R` / `Ctrl+R` refreshes the current note from disk without discarding unsaved changes.
- **Tabs:** `⌘T` / `Ctrl+T` opens New Tab, with quick actions and recently visited notes. `⌘W` / `Ctrl+W` closes the current tab immediately while pending edits save in the background. If the save fails, Writeback restores the tab with its draft intact. Closing the last tab leaves the launcher visible; press the shortcut again to close the workspace window. Drag a tab up or down in the sidebar to reorder it, or focus it and press `Alt+Shift+↑` / `Alt+Shift+↓` (`Option+Shift` on macOS). Tab order is saved.
- **Vim copy:** Yanking to the default register (for example, `yy`, Visual `y`, or `:yank`) also copies the Markdown text to the system clipboard, ready to paste into another app. Ordinary deletes and yanks to a named register such as `"a` don’t replace the system clipboard.
- **Vim quit commands:** `:q`, `:wq`, and `:x` save and close the current note tab. `:qa`, `:wqa`, and `:xa` save all notes and quit Writeback. `:q!` and `:qa!` discard changes not yet saved; they do not roll back autosaves already written to disk.
- **Windows:** On macOS, `⌘M` minimizes, `⌘H` hides, and `⌃⌘F` toggles full screen. On macOS 15 or later, the native **Window** menu also handles Globe/Fn–Control tiling shortcuts, including `Fn–Ctrl–F` to fill the desktop and `Fn–Ctrl–R` to restore the previous size. On Windows/Linux, `F11` toggles full screen and `Alt+F4` is handled by the window manager. `⌘Q` / `Ctrl+Q` saves and quits.

### Multiple cursors

- **Alt-click** (**Option-click** on macOS) adds a cursor. You can also add a cursor above or below with **Ctrl+Alt+↑/↓** (**Cmd+Option+↑/↓** on macOS).
- **Shift+Alt-drag** (**Shift+Option-drag** on macOS) or **middle-button drag** selects a rectangle, one editable range per line.
- Click normally to keep just one cursor, or press **Escape** to clear the extra cursors and hide the caret. The gestures work in Source and Live Preview, including with Vim enabled; Vim still handles its own Visual Block mode.

### Markdown in Live Preview

Writeback keeps one editable Markdown document. Move the caret into a construct to edit its markup, use **Edit** on a rendered block, or switch to **Source** to see everything. Rendering does not rewrite files.

- **Math:** `$e^{i\pi}+1=0$` renders inline. Use `$$` on its own lines for a display equation, or `$$x^2$$` on one line. Math runs offline with [KaTeX](https://katex.org/docs/supported.html), so some MathJax-only commands and packages differ.
- **HTML and rules:** Live Preview renders sanitized HTML, including `<u>` underline, `<s>` strikethrough, tables, and disclosures, and hides `<!-- HTML comments -->`. Keep HTML blocks complete, with no blank lines inside; Markdown inside them stays literal. Use `<span style="font-family: cursive">text</span>` for safe inline styling, or paste class rules into **Settings → Advanced → HTML CSS snippet** and choose **Apply HTML styles**. Scripts, handlers, and styles that fetch resources or affect the app UI are blocked. Markdown dividers (`---`, `***`, `___`, including spaced variants) render as rules; YAML and Setext underlines retain their meaning.
- **Properties:** In Live Preview, click a value to edit it in place, toggle a checkbox directly, or use **Edit** beside a linked value. Choose **+ Add property** or press `⌘;` / `Ctrl+;` (including on notes without properties). Use **Cancel** or `Esc` to discard the draft. Settings lets you show Properties, hide them, or display the YAML while keeping the body in Live Preview. Edits use normal note saving and undo.
- **Aliases:** Add an `aliases` list in Properties. Type an alias after `[[` and press Enter on the suggestion to insert `[[Actual note|Alias]]`. Aliases also work in Quick Open. Use **Find Unlinked Alias Mentions** from the command palette on the target note to find existing mentions and link them without changing the displayed wording.
- **Tags:** Use `#inbox/to-read` in a note or add a `tags` property (for example, `tags: [inbox/to-read, reading]` in Source). Click a tag to focus Search All Notes with a filter such as `tag:#inbox`, type that filter yourself, or choose **Browse tags** in Settings to see the hierarchy and note counts. Matching ignores case, and parent tags include descendants.
- **Web pages:** Write `<iframe src="https://example.org" title="Reference" height="420"></iframe>` and choose **Load preview** in Live Preview. The page runs in a sandbox and **Unload preview** disconnects it. X/Twitter post embeds written as `![](https://x.com/…/status/…)` use the same controls to show a text preview without third-party scripts or media. **Open in browser** is available for sites that block framing. On desktop, `![](https://www.youtube.com/watch?v=M7lc1UVf-VE)` offers **Load player** for the official YouTube player, then **Play** inside the note. Inline playback has been verified on macOS, Linux, and Windows. Use **Open in browser** if a video blocks embedding or the player does not load.
- **Callouts:** Write `> [!warning] Be careful` above a quoted Markdown body. All 13 built-in types have distinct icons and colors, and aliases such as `[!faq]` use the matching type’s style. Nest callouts with another `>`, or add `+` (open) or `-` (closed) after the type for a foldable callout. The chevron immediately after its title opens or closes the card, without editing the Markdown.
- **Other formatting:** Aligned pipe tables render with inline formatting; `==highlight==` supports Obsidian’s color emoji prefixes. Live Preview also styles tags, hides `%%` and HTML comments away from the caret, and numbers named footnotes. Edit table rows and columns in Markdown.
- **Insert attachments in a folder vault:** Paste, drop, or choose **Import files…** from **Insert Attachment** in the command palette. Use **Settings → Files and links** to choose where new copies go: the vault root (the default), a specific vault-relative folder, the current note’s folder, or a subfolder under it. Writeback creates missing destination folders as needed, keeps file extensions, and never overwrites existing files. Cancel to leave the vault and note unchanged. Pick files already in the vault to link to them in place. Undo removes the Markdown insertion, not the file on disk.
- **Attachment tabs:** Open a file from **Files** or Quick Open, follow a link to it, or click an embedded image or attachment caption to open it in a new tab. With the caret on the embed or attachment link, press `⌘Enter` / `Ctrl+Enter` in Live Preview or Source. Images have fit and zoom controls. PDFs use the bundled PDF.js viewer with scrolling pages, page navigation, selectable text, and zoom. PDF links such as `[[Report.pdf#page=3]]` open to that page.
- **Links and embeds:** Follow wikilinks and relative Markdown links to notes, headings, and `^block-id` targets. Use `![[Note#^block-id]]` to embed an excerpt. In `![[Chart.svg#invert|600]]`, `600` sets the width proportionally and `#invert` flips brightness while retaining hues in either color scheme. Image background blending independently matches solid, similarly toned backgrounds to the note or Gallery card. Local audio/video use playback controls, `![[Paper.pdf#page=3&height=400]]` previews a PDF, and `![[Map.canvas]]` shows Canvas shapes. Remote images and HTTP(S) links open on click rather than loading inside notes.
- **Diagrams and search:** Fenced `mermaid` blocks render offline. Fenced `query` blocks show linked workspace search results for words, quoted phrases, `tag:` filters, and `OR`.

See [the Markdown compatibility inventory](docs/markdown-compatibility.md) for what’s supported and what remains.

### Task statuses

Live Preview recognizes the [Minimal theme’s checkbox markers](https://minimal.guide/checklists). Right-click any task marker (or focus it and press `Shift+F10`) to choose a status. Regular checkboxes still toggle with a click; clicking an alternate icon opens the status picker.

- **Tasks:** `[ ]` to do, `[x]` done, `[/]` in progress, `[-]` canceled, `[>]` forwarded, `[<]` scheduled.
- **Notes:** `[?]` question, `[!]` important, `[*]` star, `["]` quote, `[l]` location, `[b]` bookmark, `[i]` information, `[S]` savings, `[I]` idea.
- **Other markers:** `[p]` pro, `[c]` con, `[f]` fire, `[k]` key, `[w]` win, `[u]` up, `[d]` down.

These are Markdown markers, not scheduling actions. Unknown markers remain plain text, and Source mode shows the exact character stored on disk.

### Open files from disk

- **Open File…** (`⌘O` / `Ctrl+O`, or **Open file** on the New Tab screen) lists everything in the typed folder, hidden items included, with folders first. Text after the last `/` fuzzy-filters that folder. `Enter` opens a file or enters a folder; `Tab` completes the selected name. File types Writeback cannot open are dimmed.
- Paths without a prefix, `./` and `../` are relative to the vault, or to the active external file’s folder or Documents when no vault is open. `~/…` starts at the home folder, and absolute paths also work.
- **Browse…** or `⌘⇧O` / `Ctrl+Shift+O` opens the OS file chooser. Writeback opens source and plain-text files up to 2 MiB in Source mode, with no Markdown formatting. Files with an unknown or missing extension open as plain text if their contents are text; the same applies to the vault’s file tree and Gallery. UTF-8, UTF-16 and common legacy encodings (Windows and ISO 8859 code pages, KOI8, Shift_JIS, EUC, GBK/GB18030, Big5) are detected and kept when saving. A save is refused if the file’s encoding cannot store a character you added. Common languages and configuration formats are listed in `src/source-formats.json`; formats without a parser remain editable as plain text. The macOS **File → Open File…** menu opens the same chooser. Packaged apps register Markdown and plain text for the file manager’s **Open With** action.
- Supported files open in place. Files outside the vault appear in the sidebar’s **Files** section. Edits save to the original path, and Writeback refuses to save over a changed revision. Tabs for files outside the selected vault are session-only.

### Desktop smoke test

On a logged-in macOS desktop, grant your terminal Accessibility permission and leave the desktop idle while the test runs:

```sh
APPLE_SIGNING_IDENTITY=- npm run tauri -- build --bundles app \
  --config '{"productName":"Writeback Smoke","identifier":"dev.felixb.writeback.smoke"}'
swift scripts/macos-smoke.swift "src-tauri/target/release/bundle/macos/Writeback Smoke.app"
# Test the native folder picker, in-place creation, and relaunch with a temporary vault:
swift scripts/macos-smoke.swift "src-tauri/target/release/bundle/macos/Writeback Smoke.app" --vault-only
```

The script drives native keyboard and mouse input, reads the accessibility tree, and checks the actual Markdown bytes. It writes only synthetic notes in the smoke app's separate application-data directory; each run uses unique note text. The same checks can be performed manually:

1. Create a new note with `⌘N`. Confirm it opens in a new tab of the same window and receives typing without a click.
2. Find the new note via Quick Open. Inspect its `.md` file in `Workspace` for the expected bytes. Insert a link to it in a hub, verify the saved link, then click it to reopen the note.
3. Put the caret near the end of a scrollable hub, switch tabs, and return. Quit and relaunch; check the active hub, caret line, and viewport. Toggle Source/Live Preview and confirm the source is unchanged. With Vim on, make an edit with `o` and leave insert mode with `Esc`.
4. On macOS, make another edit and press `⌘Q` immediately, without waiting for “Saved locally.” Confirm the last edit is on disk before relaunching. On Windows/Linux, repeat with the window close control.

## Checks

```sh
npm run check
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --debug --no-bundle
```

Run these checks locally. A passing build does not verify desktop focus, input composition, or accessibility behavior.
