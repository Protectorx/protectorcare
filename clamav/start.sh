#!/bin/sh
# One container, three jobs: pull the virus DB (once), keep it fresh (background), run clamd
# (background), then run the HTTP scan API as the container's main process.
set -eu

DBDIR=/var/lib/clamav
mkdir -p /run/clamav

# First boot has no signature database yet — download it before clamd starts (~250 MB, a minute or two).
if ! ls "$DBDIR"/*.cvd "$DBDIR"/*.cld >/dev/null 2>&1; then
  echo "[start] no virus database found — running initial freshclam (this takes a minute)…"
  freshclam --stdout || echo "[start] initial freshclam failed; the background updater will retry"
fi

# Keep the database updated for the life of the container.
freshclam -d --stdout &

# ClamAV daemon (reads /etc/clamav/clamd.conf; Foreground yes keeps it as a visible child process).
clamd &

# HTTP scan API — foreground, so this is what the container's lifecycle tracks.
exec node /app/server.mjs
