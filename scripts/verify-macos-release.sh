#!/bin/sh
# Verify the final artifact, not the pre-notarization build.
set -eu

if [ "$#" -ne 2 ]; then
    printf '%s\n' 'Usage: verify-macos-release.sh /path/to/Writeback.app EXPECTED_TEAM_ID' >&2
    exit 2
fi
app=$1
team=$2
case "$app" in
    /*.app) ;;
    *) printf '%s\n' 'Use an absolute .app path.' >&2; exit 2 ;;
esac
case "$team" in
    ''|*[!A-Z0-9]*) printf '%s\n' 'Supply the expected Apple team ID.' >&2; exit 2 ;;
esac
[ "${#team}" -eq 10 ] || exit 2
[ -d "$app/Contents" ] || exit 2

# Developer ID Application leaf and Developer ID intermediate, not a local ad-hoc
# or development signature. Team pin comes from release policy, not the artifact.
requirement='anchor apple generic and identifier "dev.felixb.writeback" and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "'"$team"'"'
/usr/bin/codesign --verify --deep --strict --verbose=2 "$app"
/usr/bin/codesign --verify --strict -R "=$requirement" "$app"
signature=$(/usr/bin/codesign --display --verbose=4 "$app" 2>&1)
if ! printf '%s\n' "$signature" | /usr/bin/grep -Eq '^CodeDirectory .*flags=0x[0-9a-f]+\(([^)]*,)?runtime([,)]|$)'; then
    printf '%s\n' 'The bundle is missing the hardened runtime flag.' >&2
    exit 1
fi
/usr/bin/xcrun stapler validate "$app"
/usr/sbin/spctl --assess --type execute --verbose=4 "$app"
printf '%s\n' 'Writeback signature, hardened runtime, stapled ticket, and Gatekeeper checks passed.'
