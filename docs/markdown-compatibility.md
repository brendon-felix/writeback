# Obsidian Markdown compatibility in Writeback

This inventory follows Obsidian Help’s [basic syntax](https://obsidian.md/help/syntax), [advanced syntax](https://obsidian.md/help/advanced-syntax), [Markdown extensions](https://obsidian.md/help/obsidian-flavored-markdown), [HTML](https://obsidian.md/help/html), and [callouts](https://obsidian.md/help/callouts). The target is comparable editing and presentation, not Obsidian configuration or plugin compatibility. All markup remains in the same editable source buffer.

## Available in Live Preview

- **Text and paragraphs:** hard breaks, escapes, entities, bold, italics, combined emphasis, strikethrough, inline code and highlights (`==…==`, including color emoji prefixes). Physical lines remain separate in the editor; there is no separate Reading view or strict-line-break setting.
- **Headings, quotes and dividers:** ATX and Setext headings, section folding, blockquotes, and thematic breaks (`***`, `---`, `___`, including spaced variants). Setext marks stay visible, and YAML is kept separate from rules.
- **Lists and code:** ordered/unordered and nested lists, folding and editable task boxes, standard and supported alternate task markers, inline and fenced/indented code. Fenced code uses the available CodeMirror languages, not Prism.
- **Links:** wikilinks and aliases, note-relative Markdown links, inline/reference HTTP(S) links and autolinks, same-note and cross-note headings, and `^block-id` targets. Wikilinks with missing or ambiguous note targets use a faded version of the normal link color; unfinished wikilink syntax stays visible and faded. Unresolved vault links don’t pick a random file. There is no cross-vault `obsidian://` routing, rename tracking, graph or backlinks.
- **Math:** inline `$…$`; display `$$…$$` on its own line or between fence lines. KaTeX bundles fonts and renders offline. MathJax-only packages and commands, nested display fences, persistent macros shared across expressions, and cross-equation references aren’t supported.
- **HTML:** static block and common paired inline tags, including native disclosures, tables, lists, and `<u>`/`<kbd>`. Markdown inside HTML stays literal. Notes cannot apply arbitrary CSS, inject scripts/handlers, or load frames, forms, or resources through HTML. HTTP(S) links require deliberate activation and open outside the editor.
- **Tables:** headers, alignment, rows, inline emphasis/code/links/math and escaped pipes in wikilinks. The rendered table has an Edit action to reveal its source. Spreadsheet-style cell editing, insertion menus, row sorting/reordering, and image widgets inside cells are not implemented.
- **Callouts:** standard type colors and aliases, default/custom titles, `+`/`-` disclosure and Markdown body content. Nested quotes remain editable; nested visual chrome and Obsidian’s type picker and CSS overrides aren’t replicated.
- **Footnotes, comments, tags and properties:** named `[^id]` footnotes with numbering, jump-to-definition and indented continuation. Inline `^[…]` notes share the numbering and can be expanded in place in Live Preview. `%%…%%` and HTML comments are hidden away from the caret; inline tags are styled; YAML properties are preserved in Source. No tag browser, properties inspector or property-driven UI.
- **Images:** `![[image.png]]`, `![[image.png|200]]` (proportional width), `![[image.png|640x480]]` (width × height), and `![[image.png|Alt text|200]]`, plus vault-local Markdown images. PNG, JPEG, GIF, WebP, and sanitized SVG files up to 8 MiB resolve beside the note or from the vault root. A bare wikilink filename can also resolve to a unique image elsewhere in the vault; use an explicit vault-relative path to disambiguate. Hidden paths and symlinks are excluded. Remote images are explicit browser links, not automatic requests.

- **Note and block embeds:** `![[Note]]`, `![[Note#Heading]]`, `![[Note#Parent#Child]]`, and `![[Note#^id]]` show a read-only Markdown preview with a link to the original. Block IDs work on paragraphs, list items, and on a separate line following a structured block. Source syntax and preview titles use the wikilink color. Previews are bounded, refresh when a visible target saves or when the vault catalog refreshes, and do not recursively expand nested note embeds.
- **Dark-mode images:** add `#invert` before any size, as in `![[Chart.svg#invert|600]]`. This uses the same inversion and hue-rotation approach as Minimal for raster and SVG files; it does not change the attachment or affect light mode. SVG is rendered as an image, with scripts, foreign content, and external resources removed.

## Still outstanding

- Mermaid diagrams and diagram-to-note links. Mermaid fences remain editable code.
- PDF, audio, video, Canvas and search embeds, embedded web content, and recursive note embeds.
- Rich table controls, Reading view, and the fuller properties and tag workflows described above.

## Verification

`npm test` exercises parsing, source preservation, and widgets. With Vite running, `swift scripts/webkit-smoke.swift scripts/rich-markdown.js` checks real WebKit layout, math fonts, dividers, safe disclosures, tables, local image decoding, callout disclosure and the source toggle. The native `--vault-only` smoke also checks raster attachments in the isolated app.
