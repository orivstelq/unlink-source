#!/bin/sh
# Public loader metadata only. This does not authenticate a PostgreSQL session.
set -eu
[ "$#" -eq 0 ] || exit 64
for tool in psql pg_dump pg_restore; do
    resolved=$(ldd "/opt/pg/bin/$tool")
    printf '%s\n' "$tool" "$resolved"
    case "$resolved" in *'not found'*) exit 78 ;; esac
    case "$resolved" in *'/opt/unlink/libpq-peer-pin.so'*) ;; *) exit 78 ;; esac
done
