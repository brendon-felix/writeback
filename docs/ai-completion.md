# AI completion in Writeback

Open **Settings → AI Completion** or run **Configure or Repair AI Completion** from the command palette. Completion is **Off** by default in each workspace. Choose **On request** or **As you type**, select a provider, and click **Apply AI settings**. The first time you enable a destination for note completion, approve that destination in the native confirmation dialog. Model and server settings for each provider are remembered separately in each workspace.

- **Request**: `⌘⇧Enter` on macOS, `Ctrl+Shift+Enter` elsewhere, or **Request AI Completion** in the command palette.
- **Accept**: `Tab` inserts the visible suggestion as plain Markdown. If you type text that matches the suggestion, the untyped part stays visible and Tab inserts only that remainder. One Undo removes the text inserted by Tab. Without a suggestion, Tab keeps its existing editor behavior. Existing wikilink, tag, and highlight pickers have priority.
- **Dismiss**: `Esc` discards a suggestion. In Vim Insert mode it also leaves Insert mode, as usual. Non-matching edits, moving the caret, or leaving the editor also clear the suggestion.
- **Turn off immediately**: run **Turn Off AI Completion for This Workspace** from the command palette. This revokes the approval for sending note text.

## Connect and repair

### GitHub Copilot

Install the [official GitHub Copilot language server](https://github.com/github/copilot-language-server-release) on the machine where Writeback runs, for example:

```sh
npm install -g @github/copilot-language-server
```

Writeback uses the installed executable; it does not download one or accept a GitHub access token. Make `copilot-language-server` available on Writeback's `PATH` (`copilot-language-server.exe` on Windows). On macOS, Writeback also looks in `/opt/homebrew/bin` and `/usr/local/bin` when launched from the GUI. If your installation is elsewhere, launch Writeback with `WRITEBACK_COPILOT_LANGUAGE_SERVER` set to the absolute path of the official executable.

1. Select **GitHub Copilot** and click **Connect GitHub Copilot**.
2. Copy the device code, click **Open GitHub to authorize**, and enter the code at `github.com/login/device`. Approve the connection using an account with Copilot access.
3. Once Writeback shows **Connected**, select a suggestion mode and apply. Writeback attempts to resume your saved Copilot session when an enabled workspace opens. The language server manages that session; Writeback does not store a GitHub token.

Use **Get a new code** if the old code expired, **Reconnect** to restart the language server without signing out, or **Sign out** and connect again to change accounts. **Test with sample text** sends a fixed example instead of your note. If GitHub authorization succeeded but completion still fails, check your Copilot entitlement and server installation before trying again.

### Ollama and llama.cpp

- **Local Ollama**: leave the URL blank for `http://127.0.0.1:11434`, and enter the exact model tag you've installed, such as `llama3.2`. The server must expose `/api/generate`.
- **Remote Ollama**: enter your HTTPS base URL (for example `https://ollama.felixb.dev`) and a model available on that server. Add a bearer token if the reverse proxy requires it. Use the final URL; requests do not follow redirects. **Test with sample text** verifies routing and model configuration without sending notes.
- **llama.cpp / OpenAI-compatible**: start a server with a chat/instruct model and set its model name or alias. The default is `http://127.0.0.1:8080`; this uses the OpenAI-compatible `/v1/chat/completions` route, not a native fill-in-the-middle route. A bearer token is optional.

### API-key providers

OpenAI uses Chat Completions, Anthropic uses Messages, and Gemini uses `generateContent`. Use a project API key with access to the selected model. Choose a small, fast model for inline suggestions. Writeback never saves keys in the vault or app preferences. **Remember on this device** uses the OS credential store, scoped to the current workspace, provider, and server URL; on Linux this requires an active Secret Service. If secure storage is unavailable or you prefer not to save the key, uncheck it to use the key just for the current session. Enter a replacement key and apply, or use **Forget key** to remove the credential for the current provider and endpoint. **Test with sample text** also works before turning completion on. If the destination isn’t already approved, Writeback asks to send a fixed sample once; approving this test does not enable note completion.

## What gets sent and when

Writeback sends a bounded prefix and suffix around the caret from the **current note**, not a vault search, attachments, your file path, or frontmatter. Nearby body text can still contain private information. Choose a workspace and a provider you trust; GitHub receives a synthetic document, so repo- or path-based provider rules should not be your only safeguard. HTTP servers must use HTTPS except on loopback. Writeback does not forward credentials through redirects.

Automatic suggestions wait for a 450 ms pause after typing prose at the end of a line. They stay out of selections, IME composition, Vim Normal/Visual mode, search or Markdown completion popups, frontmatter, and structured contexts such as fenced code, links, comments, and tables. Pasting, undoing, or accepting a suggestion does not trigger a new one. On connection errors, automatic requests pause until you repair the connection, request manually, or dismiss the error. A request that reached a provider may finish after you dismiss it, but a stale result will not appear or be inserted.

Live Preview styles common inline Markdown (emphasis, code, highlights, and link labels) in dimmed, inert ghost text. It does not execute HTML or fetch resources from a suggestion. Source shows the literal Markdown. Some block syntax remains literal until accepted. This version suggests insertions only; it does not replace existing text or support partial acceptance.

## Design references and verification

- The [Obsidian GitHub Copilot plugin's event handling](https://github.com/Pierrad/obsidian-github-copilot/blob/22b88fd0e1976d9c08ee245a20a31541f5f32869/src/events/EventManager.ts#L25-L49) informed the debounced/manual modes and cursor-anchored inline suggestions. Its [Tab/list interaction](https://github.com/Pierrad/obsidian-github-copilot/issues/38) is why the acceptance key is conditional.
- [Zed's edit-prediction source](https://github.com/zed-industries/zed/blob/635c316ad0416d98d06e4d6f2262bb8b85fc6e43/crates/editor/src/edit_prediction.rs) informed request invalidation, selection and IME handling, and distinguishing inline insertions from replacements. [Zed's Copilot implementation](https://github.com/zed-industries/zed/blob/635c316ad0416d98d06e4d6f2262bb8b85fc6e43/crates/copilot/src/copilot.rs) informed the language-server status check.
- Tests: `npm test` covers editor transactions and rendering; `cargo test --locked --lib` from `src-tauri` covers provider request shapes, credential scoping, and the mocked Copilot language-server lifecycle. With Vite running, run `scripts/ai-completion.js` against `/scripts/webkit-fixture.html` in Playwright. That test uses mocked IPC and synthetic notes to check setup, repair, the ghost widget, and exact autosave. Live provider sign-in and results depend on your credentials/model and are not exercised by these checks.
