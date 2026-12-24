# Obsidian Sync cutover checklist

**Not approved for personal vaults.** Setup now accepts ordinary vaults, but two-device acceptance has not passed. Signing alone does not clear the sync gates below. Rehearse with a copy of the vault and leave your existing Obsidian Sync connection intact.

## Release acceptance — test fresh installs on each supported platform

Record the exact artifact, source commit, configured server, platform and pass/fail for each item. Use two physical devices with separate local folders, secure stores and browser sign-ins, not two windows sharing one app profile.

- Sign in and enroll after explicit consent. Verify the app offers no plaintext fallback. Reject a wrong account and an invalid recovery code without leaving a published folder. Use a valid recovery code on the second device to create a fresh copy. Enter the code only in the native dialog; never include it in evidence.
- Match note and attachment byte hashes on the two devices. Edit, rename and delete from each device in turn, confirm the other follows, then restore a deleted item or prior version and verify it on both devices. Test representative file sizes and names; a blocked or excluded file is not a successful migration.
- Quit and relaunch both apps without signing back in. Confirm they can unlock the same vaults and exchange new edits. Disconnect one device, edit, reconnect, and confirm sync resumes. Interrupt a write and a second-device download; confirm replay does not duplicate changes or publish a partial vault.
- Edit the same note on both devices while offline. After reconnecting, confirm neither version is lost, the app explains the blockage, and an explicit resolution preserves both versions and returns both devices to normal sync. Also exercise an edit versus a rename or deletion.
- Restore an independent server backup on an isolated service; verify it contains the expected encrypted revisions and can be reopened with the recovery code. A server backup without the code is not enough. Rehearse device loss and document what edits would be lost if the latest backup had to be restored.
- On macOS, use the [release verifier](macos-release.md) on the extracted, notarized archive. Verify first launch through Finder, launch through Spotlight, and secure-storage behavior after restart with that exact signed build.

## Migration — only after acceptance passes

1. With Obsidian Sync still active, let all devices finish syncing. On the chosen source, take an independent backup of the entire local vault, including hidden settings and plugins. Keep the backup outside either sync system and verify it is readable.
2. Rehearse from a separate local copy. Inventory file and directory names, byte sizes, file counts and total size; distinguish preserved local-only items such as `.obsidian` from content expected on all devices. Compare hashes against this inventory after enrollment and recovery. Do not copy Writeback's internal journal into a different vault. Do not assume Obsidian's cloud history transfers.
3. For the actual switch, stop edits on all devices and take a fresh backup after Obsidian Sync finishes. Keep the original vaults intact. Enroll a **new local copy** that Obsidian Sync does not manage; recover to another fresh folder on the second device. Never point both sync engines at the same local folder. Verify both inventories before allowing edits to resume in Writeback.
4. Keep the old Obsidian vault and its service available during the observation period. Treat it as read-only until you've decided to finalize or roll back. Do not cancel the old service or delete its remote vault as part of the initial switch.

## Rollback

Stop Writeback Sync and edits on all devices. Save independent copies of the latest local folders before switching tools. Compare them with the cutover inventory: preserve edits, renames and deletions made since cutover and reconcile differences in a separate folder before reintroducing them to Obsidian Sync. Do not overwrite an existing vault with an older backup or merge two journals. Resume Obsidian Sync on the original supported copy only after checking for divergence and verifying recovery. Rehearse this sequence on disposable data before relying on it.
