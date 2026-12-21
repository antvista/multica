#!/usr/bin/env bash
set -euo pipefail

env_file="${1:-}"
archive="${2:-}"
action="${3:---check}"
if [ "$#" -gt 3 ] || [ ! -f "$env_file" ] || [ ! -f "$archive" ] || [[ "$action" != --check && "$action" != --execute ]]; then
  echo "Usage: bash scripts/restore-database.sh ENV_FILE TRUSTED_CUSTOM_DUMP [--check|--execute]" >&2
  exit 1
fi
set -a
# shellcheck disable=SC1090
. "$env_file"
set +a
if [ "${POSTGRES_MODE:-auto}" != native ] || [ -n "${PGHOSTADDR:-}" ] || [ -n "${PGSERVICE:-}" ]; then
  echo "Restore requires native mode without PGHOSTADDR or PGSERVICE overrides." >&2
  exit 1
fi
for tool in node pg_restore; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Restore requires $tool." >&2
    exit 1
  fi
done
if ! target="$(node -e '
  try {
    const u = new URL(process.argv[1]);
    if (!["postgres:", "postgresql:"].includes(u.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) process.exit(1);
    if (u.hash || ["host", "hostaddr", "service", "dbname"].some(k => u.searchParams.has(k))) process.exit(1);
    const name = decodeURIComponent(u.pathname.slice(1));
    if (!/^restore_[a-z0-9_]+$/.test(name)) process.exit(1);
    console.log(name);
  } catch { process.exit(1); }
' "${DATABASE_URL:-}" 2>/dev/null)"; then
  echo "Restore target must be a local, dedicated restore_* database without connection-target overrides." >&2
  exit 1
fi

umask 077
scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT
cp "$archive" "$scratch/archive.dump"
if ! node -e '
  const fs = require("node:fs");
  const fd = fs.openSync(process.argv[1], "r");
  const header = Buffer.alloc(5);
  const size = fs.readSync(fd, header, 0, 5, 0);
  fs.closeSync(fd);
  if (size !== 5 || header.toString() !== "PGDMP") process.exit(1);
' "$scratch/archive.dump" >/dev/null 2>&1 || ! pg_restore --list "$scratch/archive.dump" >/dev/null 2>&1; then
  echo "Backup is not a readable PostgreSQL custom-format archive." >&2
  exit 1
fi
printf 'Target database: %s\n' "$target"
echo "Only use trusted backups: archive contents can execute SQL. No source trust is established by format validation."
if [ "$action" = --check ]; then
  echo "Archive format checked. No database connection was made."
  exit 0
fi
if ! command -v psql >/dev/null 2>&1; then
  echo "Restore execution requires psql." >&2
  exit 1
fi
if [ "${RESTORE_TARGET_IDLE:-0}" != 1 ]; then
  echo "Stop all applications and other writers using the dedicated target, then set RESTORE_TARGET_IDLE=1. This script does not enforce concurrent isolation." >&2
  exit 1
fi
echo "The existing target must remain empty and unused by other writers throughout restoration. No database will be created or cleared."
printf 'Type the target database name to confirm restoration: '
if ! IFS= read -r answer || [ "$answer" != "$target" ]; then
  echo "Cancelled."
  exit 2
fi
if ! empty="$(PGCONNECT_TIMEOUT=3 psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1 -At 2>/dev/null <<'SQL'
SELECT NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_namespace WHERE nspname NOT IN ('public', 'information_schema') AND nspname !~ '^pg_'
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_depend d
  JOIN pg_catalog.pg_namespace n ON d.refclassid='pg_catalog.pg_namespace'::pg_catalog.regclass AND d.refobjid=n.oid
  WHERE n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname !~ '^pg_'
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_extension WHERE extname <> 'plpgsql'
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_largeobject_metadata
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_event_trigger
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_foreign_data_wrapper
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_foreign_server
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_publication
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_subscription
  UNION ALL
  SELECT 1 FROM pg_catalog.pg_default_acl
);
SQL
)" || [ "$empty" != t ]; then
  echo "Restore refused: target is not empty or cannot be inspected." >&2
  exit 1
fi
if ! PGCONNECT_TIMEOUT=3 pg_restore --single-transaction --exit-on-error --no-owner --no-privileges --dbname "$DATABASE_URL" "$scratch/archive.dump" >/dev/null 2>&1; then
  echo "Restore failed or commit status is uncertain. Inspect the dedicated target before deciding whether to retry." >&2
  exit 1
fi
echo "Restore completed in one transaction. Application data and migration compatibility still require acceptance checks."
