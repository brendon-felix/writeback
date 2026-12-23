# Writeback Sync foundation

Writeback should keep vaults as ordinary local folders while a separate service retains a revision history. The goal is the recovery and visibility of Obsidian Sync, not matching every setting or speaking Obsidian's protocol.

## Run the localhost preview

Use disposable files only. In one terminal, start the journal on the same machine as the desktop app:

```sh
export SYNC_DB="$(mktemp -d)/journal.sqlite3"
cargo run --locked --manifest-path sync-server/Cargo.toml
```

In another terminal, launch the desktop app with a marked synthetic vault:

```sh
sandbox=$(mktemp -d)
export WRITEBACK_SYNC_SANDBOX="$(cd "$sandbox" && pwd -P)"
mkdir "$WRITEBACK_SYNC_SANDBOX/Replica-A" "$WRITEBACK_SYNC_SANDBOX/Replica-B"
touch "$WRITEBACK_SYNC_SANDBOX/Replica-A/.writeback-sync-preview" \
      "$WRITEBACK_SYNC_SANDBOX/Replica-B/.writeback-sync-preview"
printf '# Hello from Replica A\n' > "$WRITEBACK_SYNC_SANDBOX/Replica-A/Example.md"
npm ci
npm run tauri -- dev
```

Open Replica-A via **Open Folder as Vault**. Use **Sync icon → Sync settings**, configure excluded folders if needed, confirm synthetic data, and enable the preview. Switch to Replica-B and enable it separately to pull the same file. The icon shows idle, pause, offline and attention states; its menu offers log, deleted files, history and checkpoints. Use a fresh journal and sandbox for a separate experiment. `SYNC_PORT` on the server and `WRITEBACK_SYNC_PORT` on the desktop must match if not using default port 3091.

This is one localhost journal with no accounts, transport security, end-to-end encryption, retention/backup automation, or production crash-recovery guarantees. Restore is available for individual deleted files; checkpoints are named sequence markers, not vault-wide rollback. The preview limits files to 256 KiB and each scan to 2,000 files, and currently replays the bounded journal rather than maintaining an incremental index. Do not connect real vaults.

## Reference walkthrough

On macOS, the green checkmark opens a small status menu: Pause/Resume, Version history, Activity log, Deleted files, and Settings. Pause changed both the icon label and engine state; resuming returned it to Fully synced. Activity log is a modal with text search, category/device filters, and Copy sync log. Deleted files lists path, device, and time, and selecting a file opens its history. Bulk restore uses checkboxes and shows the selected count before restoring. Settings includes storage usage, conflict policy (Automatically merge or Create conflict file), device name, and excluded folders and file categories. The live vault was left synced; nothing was restored or deleted.

Sources: [Status icon and activity log](https://raw.githubusercontent.com/obsidianmd/obsidian-help/master/en/Obsidian%20Sync/Status%20icon%20and%20messages.md), [Version history](https://raw.githubusercontent.com/obsidianmd/obsidian-help/master/en/Obsidian%20Sync/Version%20history.md), [Conflict resolution](https://raw.githubusercontent.com/obsidianmd/obsidian-help/master/en/Obsidian%20Sync/Troubleshoot%20Obsidian%20Sync.md).

| Reference | What to borrow | What not to copy |
| --- | --- | --- |
| [Self-hosted LiveSync](https://github.com/vrtmrz/obsidian-livesync) (MIT) | Plain files, safe auto-merge for simple conflicts, explicit setup, server behind a separate interface | Obsidian plugin runtime and backend replication model |
| [Syncthing](https://docs.syncthing.net/users/syncing.html) | Watcher plus periodic reconciliation; atomic file replacement; keep both sides of an ambiguous conflict; handle case collisions explicitly | File-level replication as a substitute for note-aware merging or synced recovery history |
| [Remotely Save](https://github.com/remotely-save/remotely-save) (upstream calls it source-available) | Path/size filters and sensible bring-your-own-storage UX | Do not assume reusable open-source licensing; advanced merging is a Pro feature |

## Product decisions

- A single icon should report actual sync state, not just endpoint reachability. Keep not configured, paused, syncing, offline, attention needed, and caught up distinct. Make the same activity, deleted files, storage and recovery views easy to reach from that icon.
- Activity should show upload/download, delete, restore, merge/conflict, skipped paths and errors. Keep diagnostics persistent and never include note bodies or credentials in logs. Provide a clear storage breakdown: live bytes and retained versions, including deleted content. Do not invent a quota.
- Prioritize **excluded folders** as the first selective-sync setting: it protects private subtrees and avoids uploading bulky directories. Apply it in both directions before the first transfer. Adding an exclusion must not turn its existing files into remote deletions; removing one requires reconciliation, not unconditional upload. Also surface device naming and pause/resume; defer Obsidian-specific plugin/theme switches.
- Use three-way Markdown merges against the last common revision. Keep both versions for ambiguous overlaps, binary files and delete/edit races, and link their recovery entries in the activity log. No conflict markers inserted into live notes. Restore creates a new revision; a checkpoint identifies a recoverable vault state, not a second sync engine.
- Integrate with Writeback's watcher and existing stale-revision save guards. Test with synthetic vaults on two independent clients and a separate network service before connecting real data. Cover restart/replay, offline edits, rename/delete, exclusion changes, Unicode/case collisions, and dirty open editor buffers. Scope device enrollment and access, secure client key storage, established end-to-end encryption, retention/backup, and crash recovery before real-vault rollout.
