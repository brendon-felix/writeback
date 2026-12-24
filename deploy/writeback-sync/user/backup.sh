#!/bin/sh
# Take a verified online snapshot and keep the newest 14. Same-host only: this
# does not protect against losing the machine or its disk.
set -eu
umask 077
state="$HOME/.local/state/writeback-sync"
backups="$state/backups"
mkdir -p "$backups"
snap="$backups/sync-v2-$(date -u +%Y%m%dT%H%M%SZ).sqlite3"
trap 'rm -f "$snap.partial"' EXIT
sqlite3 -bail -readonly "$state/sync-v2.sqlite3" '.timeout 5000' ".backup '$snap.partial'"
test "$(sqlite3 -bail -readonly "$snap.partial" 'PRAGMA integrity_check;')" = ok
test -z "$(sqlite3 -bail -readonly "$snap.partial" 'PRAGMA foreign_key_check;')"
mv "$snap.partial" "$snap"
# Names are fixed-format UTC timestamps, so the glob expands oldest first.
set -- "$backups"/sync-v2-*.sqlite3
while [ "$#" -gt 14 ]; do
    rm -f -- "$1"
    shift
done
