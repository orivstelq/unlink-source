#!/bin/sh
set -eu
# This package has a single reviewed launch contract. No user SQL/config argv.
[ "$#" -eq 0 ] || { echo 'DATABASE_CONFIGURATION_REJECTED' >&2; exit 64; }
[ "$(id -u)" != 0 ] || exit 64
[ "${PGDATA:-}" = /var/lib/postgresql/data/pgdata ] || exit 64
[ "${POSTGRES_USER:-}" = rehearsal_admin ] || exit 64
[ "${POSTGRES_PASSWORD_FILE:-}" = /run/credentials/admin-password ] || exit 64
[ "${POSTGRES_INITDB_ARGS:-}" = '--auth-host=scram-sha-256 --auth-local=scram-sha-256' ] || exit 64
[ -z "${POSTGRES_HOST_AUTH_METHOD:-}${POSTGRES_PASSWORD:-}${PGOPTIONS:-}" ] || exit 64
exec /usr/local/bin/docker-entrypoint.sh postgres -c config_file=/etc/unlink/postgresql.conf -c hba_file=/etc/unlink/pg_hba.conf
