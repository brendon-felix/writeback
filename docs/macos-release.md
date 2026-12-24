# macOS release gate

`install.nu` makes a local ad-hoc build. It is not the release installer and does not prove notarization. Leave the existing app in place until the steps below pass with the **final** artifact. A Developer ID signature does not make a plaintext pilot safe for personal data.

## Prerequisites

- An approved Apple Developer team and its 10-character Team ID, recorded independently of the artifact. On the build Mac, `security find-identity -v -p codesigning` must list a valid **Developer ID Application** identity for that team, with the private key in the login Keychain. An Apple Development identity is not sufficient.
- A notarization credential profile stored in the macOS Keychain by the build operator (`xcrun notarytool store-credentials`). Enter credentials only in the native tool or approved credential store; don't put them in the project, chat, shell history, or build logs. Use a separate profile name for the approved team.
- Record the source commit, target architecture, app version, evaluated backend mode and public AuthKit build settings. Check the checkout is clean. For the private pilot, use only a staging environment and disposable vaults.

## Build and verify

1. Install locked dependencies (`npm ci`); run the frontend and Rust checks. Build from the release commit with the approved `APPLE_SIGNING_IDENTITY` and `npm run tauri -- build --bundles app -- --locked`. Verify the signature before uploading. If Tauri already handled notarization and stapling for this exact bundle, skip the submission below, but still run the verifier.
2. If notarizing separately, zip the signed bundle with `ditto -c -k --keepParent "$app" "$archive"`. Submit it with `xcrun notarytool submit "$archive" --keychain-profile "$profile" --wait`. Require `Accepted`; investigate any other result. Run `xcrun stapler staple "$app"`. Recreate the distributable archive from the **stapled** app, and verify an extracted copy of that archive rather than trusting the original build directory.
3. Run `sh scripts/verify-macos-release.sh "$app" "$team_id"` on the extracted bundle. It checks the bundle ID and pinned Developer ID team, hardened runtime, the stapled ticket, and Gatekeeper assessment. Record the commit and final archive SHA-256, notarization result and verification outcome. Also launch the exact artifact through Finder on a test Mac; local assessment alone is not a Finder or Gatekeeper first-launch rehearsal.
4. Before replacing `/Applications/Writeback.app`, quit Writeback and retain a copy of the previous app and rollback notes. Test the final candidate on a disposable vault only. Verify Finder and Spotlight both launch the installed path, the macOS window chrome is intact, and account sign-in survives a clean app restart. Test actual interruption, second-device enrollment, convergence, deletion/recovery and rollback separately from signing. Restore the previous app if the final candidate fails; keep the disposable vault and sync state intact for diagnosis.

Do not turn off Obsidian Sync for Arrowhead based on this checklist alone. The migration and recovery acceptance criteria are separate from signature and distribution checks.
