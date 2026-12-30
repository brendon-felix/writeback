# Obsidian command palette audit

Observed in Obsidian **1.15.1** on macOS, with the vault's existing plugins enabled. This is a snapshot of a configured vault, not a catalog of every Obsidian plugin. No listed command was run and no note text or template contents were collected.

## Capture method

I opened the live palette with a Markdown editor active and again with a temporary empty tab active, keeping both tabs open for comparable tab commands. For each pass I walked the selected row using `ArrowDown` keyboard events and checked that every selected index had a rendered row. I temporarily raised the palette's in-memory 100-result display limit so the empty-query walk could reach the tail; the limit, original tab focus, and tab layout were restored afterward. IDs and labels come from the selected rows' command entries. **239** entries appeared in the note, **116** in the empty tab, and all 116 were also in the note. The registry held **282** commands; the 43 not offered in either pass are listed separately, not counted as observed rows.

Availability is a snapshot: tab count, caret position, selection, reading/editing mode, active view, and plugin state can change which commands appear. The numbers are one-based palette positions for this run, not stable ranks. `–` means the palette did not offer the command in that context. Duplicate labels retain their distinct IDs.

Enabled community plugins: Hide Folders, Line Commands, Neighbouring Files, Note Definitions, Filename Heading Sync, Heading Shifter, Quick Archive, Quick Switch Tab, Vimrc Support, Templater, Unicode Search, Vim Yank Highlight, and Virtual Linker / Glossary. Vimrc Support and Vim Yank Highlight had no registered commands in these walks or the remaining registry entries.

## Writeback decisions

### Added or already covered

- **Editing:** Bold, italic, strikethrough, inline code and math, comments, six highlight colors, clear inline formatting, headings 1–6, promotion/demotion and relative headings, bullet/numbered lists, blockquotes, checklist and checkbox status, indent/outdent, code/math blocks, callouts, dividers, inline footnotes, tables, tags, links, embeds, and local date/time insertion. Line actions include selection, copy/cut, duplicate, move, and delete; paragraph deletion, multicursor, undo/redo, and fold/unfold are available as editor actions. Fold commands target editor folds; callout disclosure is separate.
- **Tables:** Row and column insert, delete, duplicate, move and alignment appear when the palette is opened from an editable table cell. Source and nested read-only table previews do not offer cell actions.
- **Navigation:** Find and Replace, Outline, outgoing local links, backlinks, navigation history, alphabetical and modified-time neighbors within a folder, follow internal link, and Gallery parent/containing-folder navigation. Backlinks are a bounded scan, not a complete vault index: the dialog shows its limits and does not claim that unchecked notes contain no matches.
- **Tabs and workspace:** Quick Open (including a dedicated new-tab action), New Note and New Note in Current Tab, named notes and folders, tab pinning, next/previous/numbered/last tab, close other unpinned tabs, reopen recently closed tabs in the session, focus note/file tree, vault switching and refresh, and settings. Existing Source/Live Preview, properties/aliases, attachment picker, vault-wide search and tags stay in the palette.
- **File actions:** Copy wikilink and vault-relative or absolute paths, duplicate a Markdown note, rename, move, recoverable Trash, reveal in the tree, and open/reveal managed files in the OS. Existing vault Trash can be opened in the file manager. Loose files opened outside a managed workspace are intentionally excluded from native open/reveal IPC.
- **Editor preferences:** Font size, readable/full editor width, line numbers and spellcheck. Native window zoom is distinct from editor font size.

### Not carrying over

- Obsidian-specific URI, paid Sync/log/version history, sandbox vault, diagnostic/release/help commands, unsafe reload without saving, mobile Quick Action, migration tooling, and Obsidian ribbon/right-sidebar commands. No command to open the palette from inside itself.
- Obsidian's graph animation, community-plugin management/runtime behavior, and individual local Templater shortcuts. Do not copy vault-local templates, run their scripts, or reproduce their command IDs in Writeback. The Heading Shifter's duplicate set-level commands and Neighbouring Files' duplicate aliases map to a single native action, not separate entries. Writeback keeps its own Vim bindings.

### Decisions to make together

- **Daily notes and templates:** Today/previous/next note, template insert/new-note workflows, placeholders, and unique-note IDs. Decide vault folder, naming/date rules, and whether to support only declarative templates. The ordinary date/time insertions do not assume any vault layout.
- **Bookmarks, archive and navigation depth:** Bookmark notes/headings/blocks/searches/all tabs; Quick Archive destination and rule; neighboring folders and creation-time order; local recovery/version history; full indexed or inline backlinks (versus the current bounded navigator).
- **Document operations:** Export to PDF/reading view, merge/extract notes or headings, rename headings with link rewrites, filename↔heading sync and excluded files, clear all properties, vault-wide Properties, download remote attachments, and linewise paste above/below. These need policies for output, overwrites, content scope, or clipboard access.
- **UI and specialized views:** Multi-window/split/tab-group actions, stacked tabs, community themes, global zoom and always-on-top, incremental fold levels, Canvas authoring, Bases, or a full link graph. Existing HTML/Canvas rendering and the vault Gallery are not replacements for all of those workflows.
- **Specialized plugin workflows:** Note Definitions, Virtual Linker/Glossary auto-linking, folder visibility filters, and Unicode Search. Decide whether to build native equivalents or leave them to Obsidian/the OS.

## Commands offered by the palette

```text
Note/Empty  Obsidian ID  Label
59/32  app:decrease-font-size  Decrease font size
14/–  app:delete-file  Delete current file
108/46  app:go-back  Navigate back
109/47  app:go-forward  Navigate forward
91/43  app:increase-font-size  Increase font size
71/37  app:migrate-frontmatter  Format converter: Frontmatter migration
142/71  app:open-another-vault  Open vault...
137/67  app:open-file  Open file from outside the vault...
138/68  app:open-help  Open help
140/69  app:open-sandbox-vault  Open sandbox vault
141/70  app:open-settings  Open settings
104/44  app:open-vault  Manage vaults
16/10  app:reload  Reload app without saving
163/80  app:show-debug-info  Show debug info
164/81  app:show-release-notes  Show release notes
45/23  app:switch-vault  Change vault...
212/109  app:toggle-default-new-pane-mode  Toggle default mode for new tabs
17/11  backlink:open  Backlinks: Show backlinks
36/–  backlink:open-backlinks  Backlinks: Open backlinks for the current note
37/–  backlink:toggle-backlinks-in-document  Backlinks: Toggle backlinks in document
38/19  bases:new-file  Bases: Create new base
39/20  bookmarks:bookmark-all-tabs  Bookmarks: Bookmark all tabs...
42/–  bookmarks:bookmark-current-heading  Bookmarks: Bookmark heading under cursor...
41/21  bookmarks:bookmark-current-search  Bookmarks: Bookmark current search...
40/–  bookmarks:bookmark-current-section  Bookmarks: Bookmark block under cursor...
43/–  bookmarks:bookmark-current-view  Bookmarks: Bookmark...
44/22  bookmarks:open  Bookmarks: Show bookmarks
5/4  canvas:new-file  Canvas: Create new canvas
53/29  command-palette:open  Command palette: Open command palette
15/9  daily-notes  Daily notes: Open today's daily note
31/–  editor:add-cursor-above  Add cursor above
32/–  editor:add-cursor-below  Add cursor below
93/–  editor:attach-file  Insert attachment
47/–  editor:clear-formatting  Clear formatting
162/–  editor:context-menu  Show context menu under cursor
60/–  editor:delete-paragraph  Delete paragraph
61/–  editor:download-attachments  Download attachments for current file
67/36  editor:focus  Focus on last note
68/–  editor:fold-all  Fold all headings and lists
69/–  editor:fold-less  Fold less
70/–  editor:fold-more  Fold more
92/–  editor:indent-list  Indent list item
33/–  editor:insert-embed  Add embed
94/–  editor:insert-footnote  Insert footnote
95/–  editor:insert-horizontal-rule  Insert horizontal rule
96/–  editor:insert-link  Insert Markdown link
97/–  editor:insert-mathblock  Insert math block
24/–  editor:insert-table  Insert table
35/–  editor:insert-tag  Add tag
34/–  editor:insert-wikilink  Add internal link
154/–  editor:open-search  Search current file
20/–  editor:open-search-replace  Search & replace in current file
28/–  editor:save-file  Save current file
216/–  editor:set-heading  Toggle heading
152/–  editor:set-heading-0  Remove heading
156/–  editor:set-heading-1  Set as heading 1
157/–  editor:set-heading-2  Set as heading 2
158/–  editor:set-heading-3  Set as heading 3
159/–  editor:set-heading-4  Set as heading 4
160/–  editor:set-heading-5  Set as heading 5
161/–  editor:set-heading-6  Set as heading 6
106/–  editor:swap-line-down  Move line down
107/–  editor:swap-line-up  Move line up
170/–  editor:table-col-after  Table: Add column to the right
29/–  editor:table-col-align-center  Table: Align center
173/–  editor:table-col-align-left  Table: Align left
174/–  editor:table-col-align-right  Table: Align right
169/–  editor:table-col-before  Table: Add column to the left
177/–  editor:table-col-copy  Table: Duplicate column
175/–  editor:table-col-delete  Table: Delete column
179/–  editor:table-col-right  Table: Move column right
172/–  editor:table-row-after  Table: Add row below
171/–  editor:table-row-before  Table: Add row above
178/–  editor:table-row-copy  Table: Duplicate row
176/–  editor:table-row-delete  Table: Delete row
180/–  editor:table-row-down  Table: Move row down
181/–  editor:table-row-up  Table: Move row up
209/–  editor:toggle-bold  Toggle bold
210/–  editor:toggle-code  Toggle code
211/–  editor:toggle-comments  Toggle comment
213/–  editor:toggle-fold  Toggle fold on the current line
214/–  editor:toggle-fold-properties  Toggle fold properties in current file
217/–  editor:toggle-highlight  Toggle highlight
208/–  editor:toggle-highlight-blue  Toggle blue highlight
215/–  editor:toggle-highlight-green  Toggle green highlight
221/–  editor:toggle-highlight-orange  Toggle orange highlight
223/–  editor:toggle-highlight-purple  Toggle purple highlight
226/–  editor:toggle-highlight-red  Toggle red highlight
231/–  editor:toggle-highlight-yellow  Toggle yellow highlight
218/–  editor:toggle-inline-math  Toggle inline math
219/–  editor:toggle-italics  Toggle italic
1/1  editor:toggle-line-numbers  Toggle line numbers
224/110  editor:toggle-readable-line-length  Toggle readable line length
220/–  editor:toggle-source  Toggle Live Preview/Source mode
227/111  editor:toggle-spellcheck  Toggle spellcheck
229/–  editor:toggle-strikethrough  Toggle strikethrough
233/–  editor:unfold-all  Unfold all headings and lists
235/–  editor:unindent-list  Unindent list item
26/–  file-explorer:duplicate-file  Duplicate current file
13/–  file-explorer:move-file  Move current file to another folder
10/6  file-explorer:new-file  Create new note
57/30  file-explorer:new-file-in-current-tab  Create new note in current tab
58/31  file-explorer:new-file-in-new-pane  Create note to the right
65/35  file-explorer:new-folder  Files: Create new folder
12/8  file-explorer:open  Files: Show file explorer
66/–  file-explorer:reveal-active-file  Files: Reveal current file in navigation
62/33  file-recovery:open  File recovery: Open local history
155/79  global-search:open  Search: Search in all files
25/16  graph:open  Graph view: Open graph view
77/–  graph:open-local  Graph view: Open local graph
11/7  hide-folders:toggle-attachment-folders  Hide Folders: Toggle visibility of hidden folders
205/–  insert-current-date  Templates: Insert current date
206/–  insert-current-time  Templates: Insert current time
207/108  insert-template  Templates: Insert template
236/–  insert-unique-link  Unique note creator: Add unique internal link
98/–  line-commands:copy-lines  Line Commands: Copy lines
99/–  line-commands:cut-lines  Line Commands: Cut lines
100/–  line-commands:duplicate-lines  Line Commands: Duplicate lines
101/–  line-commands:paste-after-line  Line Commands: Paste after line
102/–  line-commands:paste-before-line  Line Commands: Paste before line
103/–  line-commands:select-lines  Line Commands: Select lines
7/–  markdown:add-alias  Add alias
23/–  markdown:add-metadata-property  Add file property
46/–  markdown:clear-metadata-properties  Clear file properties
225/–  markdown:toggle-preview  Toggle reading view
110/48  neighbouring-files:folder-down  Neighbouring Files: Folder down
123/61  neighbouring-files:folder-next  Neighbouring Files: Next folder
124/62  neighbouring-files:folder-prev  Neighbouring Files: Prev folder
111/49  neighbouring-files:folder-up  Neighbouring Files: Folder up
113/51  neighbouring-files:newer-created  Neighbouring Files: Navigate to newer file (creation timestamp)
115/53  neighbouring-files:newer-modified  Neighbouring Files: Navigate to newer file (modification timestamp)
116/54  neighbouring-files:next  Neighbouring Files: Navigate to next file
21/14  neighbouring-files:next-alphabetical  Neighbouring Files: Navigate to next file (alphabetical)
112/50  neighbouring-files:next-created  Neighbouring Files: Navigate to newer file (creation timestamp)
114/52  neighbouring-files:next-modified  Neighbouring Files: Navigate to newer file (modification timestamp)
117/55  neighbouring-files:older-created  Neighbouring Files: Navigate to older file (creation timestamp)
119/57  neighbouring-files:older-modified  Neighbouring Files: Navigate to older file (modification timestamp)
121/59  neighbouring-files:prev  Neighbouring Files: Navigate to prev file
122/60  neighbouring-files:prev-alphabetical  Neighbouring Files: Navigate to prev file (alphabetical)
118/56  neighbouring-files:prev-created  Neighbouring Files: Navigate to older file (creation timestamp)
120/58  neighbouring-files:prev-modified  Neighbouring Files: Navigate to older file (modification timestamp)
128/–  note-composer:merge-file  Note composer: Merge current file with another file...
127/–  note-composer:split-file  Note composer: Extract current selection...
130/–  note-definitions:add-def-context  Note Definitions: Add definition context
129/–  note-definitions:add-definition  Note Definitions: Add definition
131/–  note-definitions:goto-definition  Note Definitions: Go to definition
132/–  note-definitions:preview-definition  Note Definitions: Preview definition
133/65  note-definitions:refresh-definitions  Note Definitions: Refresh definitions
134/–  note-definitions:register-atomic-def-file  Note Definitions: Register atomic definition file
135/–  note-definitions:register-consolidated-def-file  Note Definitions: Register consolidated definition file
63/34  obsidian-filename-heading-sync:page-heading-sync-ignore-file  Filename Heading Sync: Ignore current file
64/–  obsidian-filename-heading-sync:sync-filename-to-heading  Filename Heading Sync: Sync Filename to Heading
2/–  obsidian-filename-heading-sync:sync-heading-to-filename  Filename Heading Sync: Sync Heading to Filename
78/–  obsidian-heading-shifter:apply-heading0  Heading Shifter: Apply Heading 0
79/–  obsidian-heading-shifter:apply-heading1  Heading Shifter: Apply Heading 1
80/–  obsidian-heading-shifter:apply-heading2  Heading Shifter: Apply Heading 2
81/–  obsidian-heading-shifter:apply-heading3  Heading Shifter: Apply Heading 3
82/–  obsidian-heading-shifter:apply-heading4  Heading Shifter: Apply Heading 4
83/–  obsidian-heading-shifter:apply-heading5  Heading Shifter: Apply Heading 5
84/–  obsidian-heading-shifter:apply-heading6  Heading Shifter: Apply Heading 6
85/–  obsidian-heading-shifter:decrease-heading  Heading Shifter: Decrease Headings
86/–  obsidian-heading-shifter:increase-heading  Heading Shifter: Increase Headings
87/–  obsidian-heading-shifter:increase-heading-forced  Heading Shifter: Increase Headings(forced)
88/–  obsidian-heading-shifter:insert-heading-current  Heading Shifter: Insert Heading at current level
89/–  obsidian-heading-shifter:insert-heading-deeper  Heading Shifter: Insert Heading at one level deeper
90/–  obsidian-heading-shifter:insert-heading-higher  Heading Shifter: Insert Heading at one level higher
139/–  open-with-default-app:open  Open in default app
153/–  open-with-default-app:show  Reveal in Finder
144/72  outgoing-links:open  Outgoing links: Show outgoing links
143/–  outgoing-links:open-for-current  Outgoing links: Open outgoing links for the current file
146/73  outline:open  Outline: Show outline
145/–  outline:open-for-current  Outline: Open outline of the current file
147/74  properties:open  Properties view: Show all properties
148/75  properties:open-local  Properties view: Show file properties
149/76  quick-archive:archive-active-file  Quick Archive: Archive active file
150/77  quickswitch-tab:new-tab-quick-switch  Quick Switch Tab: Open new tab with quick switcher
151/78  switcher:open  Quick switcher: Open quick switcher
18/12  sync:open-sync-log  Sync: Open activity log
168/84  sync:open-sync-view  Sync: Show Sync history
167/–  sync:view-version-history  Sync: Open version history for the current file
182/85  tag-pane:open  Tags view: Show tags
193/96  templater-obsidian:Templates/Templater/Creation Date.md  Templater: Insert Creation Date
4/3  templater-obsidian:Templates/Templater/Date Stamp.md  Templater: Insert Date Stamp
194/97  templater-obsidian:Templates/Templater/Molecular Description.md  Templater: Insert Molecular Description
195/98  templater-obsidian:Templates/Templater/Pros and Cons.md  Templater: Insert Pros and Cons
196/99  templater-obsidian:Templates/Templater/Related Heading.md  Templater: Insert Related Heading
197/100  templater-obsidian:Templates/Templater/Sub-Topic Atoms.md  Templater: Insert Sub-Topic Atoms
198/101  templater-obsidian:Templates/Templater/Sub-Topic Description.md  Templater: Insert Sub-Topic Description
199/102  templater-obsidian:Templates/Templater/Time Stamp.md  Templater: Insert Time Stamp
200/103  templater-obsidian:Templates/Templater/Title.md  Templater: Insert Title
201/104  templater-obsidian:Templates/Templater/Unix Creation.md  Templater: Insert Unix Creation
183/86  templater-obsidian:create-Templates/Templater/Creation Date.md  Templater: Create Creation Date
30/18  templater-obsidian:create-Templates/Templater/Date Stamp.md  Templater: Create Date Stamp
184/87  templater-obsidian:create-Templates/Templater/Molecular Description.md  Templater: Create Molecular Description
186/89  templater-obsidian:create-Templates/Templater/Pros and Cons.md  Templater: Create Pros and Cons
187/90  templater-obsidian:create-Templates/Templater/Related Heading.md  Templater: Create Related Heading
188/91  templater-obsidian:create-Templates/Templater/Sub-Topic Atoms.md  Templater: Create Sub-Topic Atoms
189/92  templater-obsidian:create-Templates/Templater/Sub-Topic Description.md  Templater: Create Sub-Topic Description
190/93  templater-obsidian:create-Templates/Templater/Time Stamp.md  Templater: Create Time Stamp
191/94  templater-obsidian:create-Templates/Templater/Title.md  Templater: Create Title
192/95  templater-obsidian:create-Templates/Templater/Unix Creation.md  Templater: Create Unix Creation
185/88  templater-obsidian:create-new-note-from-template  Templater: Create new note from template
203/106  templater-obsidian:insert-templater  Templater: Open insert template modal
202/105  templater-obsidian:jump-to-next-cursor-location  Templater: Jump to next cursor location
204/107  templater-obsidian:replace-in-file-templater  Templater: Replace templates in the active file
19/13  theme:switch  Change theme...
9/5  theme:toggle-light-dark  Toggle light/dark mode
234/–  unicode-search:search-unicode-chars  Unicode Search: Search Unicode characters
237/–  virtual-linker:convert-selected-virtual-links  Virtual Linker / Glossary: Convert All Virtual Links in Selection to Real Links
27/17  virtual-linker:deactivate-virtual-linker  Virtual Linker / Glossary: Deactivate Virtual Linker
22/15  window:reset-zoom  Reset zoom
230/113  window:toggle-always-on-top  Toggle window always on top
238/115  window:zoom-in  Zoom in
239/116  window:zoom-out  Zoom out
49/25  workspace:close  Close current tab
48/24  workspace:close-others  Close all other tabs
50/26  workspace:close-others-tab-group  Close others in tab group
51/27  workspace:close-tab-group  Close this tab group
52/28  workspace:close-window  Close window
54/–  workspace:copy-full-path  Copy current file path from system root
55/–  workspace:copy-path  Copy current file path from vault folder
56/–  workspace:copy-url  Copy Obsidian URL for current file
6/–  workspace:edit-file-title  Rename file
8/–  workspace:export-pdf  Export to PDF...
72/38  workspace:goto-last-tab  Go to last tab
75/41  workspace:goto-tab-1  Go to tab #1
76/42  workspace:goto-tab-2  Go to tab #2
105/45  workspace:move-to-new-window  Move current tab to new window
125/63  workspace:new-tab  New tab
126/64  workspace:new-window  New window
73/39  workspace:next-tab  Go to next tab
136/66  workspace:open-in-new-window  Open current tab in new window
74/40  workspace:previous-tab  Go to previous tab
165/82  workspace:split-horizontal  Split down
166/83  workspace:split-vertical  Split right
222/–  workspace:toggle-pin  Toggle pin
228/112  workspace:toggle-stacked-tabs  Toggle stacked tabs
232/114  workspace:undo-close-pane  Undo close tab
3/2  zk-prefixer  Unique note creator: Create new unique note
```

## Registered but not offered in either captured context

```text
app:toggle-left-sidebar  Toggle left sidebar
app:toggle-ribbon  Toggle ribbon
app:toggle-right-sidebar  Toggle right sidebar
bases:add-item  Bases: Add item
bases:add-view  Bases: Add view
bases:change-view  Bases: Switch view...
bases:copy-table  Bases: Copy table to clipboard
bases:insert  Bases: Insert new base
bookmarks:unbookmark-current-view  Bookmarks: Remove bookmark for the current file
canvas:convert-to-file  Canvas: Convert to file...
canvas:export-as-image  Canvas: Export as image
canvas:jump-to-group  Canvas: Jump to group
daily-notes:goto-next  Daily notes: Open next daily note
daily-notes:goto-prev  Daily notes: Open previous daily note
editor:cycle-list-checklist  Cycle bullet/checkbox
editor:focus-bottom  Focus on tab group below
editor:focus-left  Focus on tab group to the left
editor:focus-right  Focus on tab group to the right
editor:focus-top  Focus on tab group above
editor:follow-link  Follow link under cursor
editor:insert-callout  Insert callout
editor:insert-codeblock  Insert code block
editor:open-link-in-new-leaf  Open link under cursor in new tab
editor:open-link-in-new-split  Open link under cursor to the right
editor:open-link-in-new-window  Open link under cursor in new window
editor:rename-heading  Rename this heading...
editor:table-col-left  Table: Move column left
editor:toggle-blockquote  Toggle blockquote
editor:toggle-bullet-list  Toggle bullet list
editor:toggle-checklist-status  Toggle checkbox status
editor:toggle-numbered-list  Toggle numbered list
graph:animate  Graph view: Start graph timelapse animation
mobile:quick-action  Configure mobile Quick Action
note-composer:extract-heading  Note composer: Extract this heading...
sync:setup  Sync: Set up Sync
virtual-linker:activate-virtual-linker  Virtual Linker / Glossary: Activate Virtual Linker
workspace:goto-tab-3  Go to tab #3
workspace:goto-tab-4  Go to tab #4
workspace:goto-tab-5  Go to tab #5
workspace:goto-tab-6  Go to tab #6
workspace:goto-tab-7  Go to tab #7
workspace:goto-tab-8  Go to tab #8
workspace:show-trash  Show trash
```
