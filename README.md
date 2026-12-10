# Writeback

A cross-platform notes workspace for putting a thought somewhere reliable and picking it up again later. The first preview focuses on quick capture, course/project context, and Vim-friendly Markdown Live Preview.

## Run locally

Install Node 22+, Rust stable, and the [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS.

```sh
npm ci
npm run tauri -- dev
```

The preview provisions an isolated **Preview workspace** under Writeback’s application data directory. Its sample notes are synthetic; it does not open existing vaults. Markdown remains plain text on disk. App chrome uses one shared UI; Tauri provides the system WebView and native desktop integration.

## Try the preview

- Open **Quick Capture**, or press `⌘⇧Space` on macOS / `Ctrl+Shift+Space` on Windows or an X11 desktop if the shortcut is available. Save with `⌘Enter` / `Ctrl+Enter`. The in-app action works without a global shortcut, including on Wayland. Returning to an external app depends on the OS focus policy.
- Open the new file under **Capture**. Switch to **Desk Lamp** or **Systems Design**, choose **Insert wikilink** (`⌘K` / `Ctrl+K`), and select the capture. Modifier-click a rendered wikilink, or put the caret inside it and press `⌘Enter` / `Ctrl+Enter`, to follow it.
- Switch between **Live Preview** and **Source** without switching documents. The Vim toggle is at the bottom. Open notes with `⌘P` / `Ctrl+P`, or use `j`/`k` on a focused sidebar item. The preview remembers tab, caret, and scroll context locally.

## Checks

```sh
npm run check
npm test
npm run build
cargo test --locked --manifest-path src-tauri/Cargo.toml
npm run tauri -- build --debug --no-bundle
```

macOS, Windows, and Linux CI is configured. A green build does not establish desktop focus, input composition, or accessibility behavior on that OS.
