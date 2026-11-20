#!/usr/bin/env bash
set -euo pipefail

if [ "${MULTICA_RUN_RESTORE_DB_TESTS:-0}" != 1 ]; then
  echo 'SKIP: set MULTICA_RUN_RESTORE_DB_TESTS=1 with an authorized local RESTORE_TEST_ADMIN_URL'
  exit 0
fi
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
admin_url="${RESTORE_TEST_ADMIN_URL:?Provide an authorized local PostgreSQL admin URL}"
node -e '
  const u = new URL(process.argv[1]);
  if (!["postgres:", "postgresql:"].includes(u.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) process.exit(1);
  if (u.hash || ["host", "hostaddr", "service", "dbname"].some(k => u.searchParams.has(k))) process.exit(1);
' "$admin_url"
if [ -n "${PGHOSTADDR:-}" ] || [ -n "${PGSERVICE:-}" ]; then
  echo 'Refusing test connection overrides' >&2
  exit 1
fi
scratch="$(mktemp -d)"
created=()
cleanup() {
  local status=$? name
  for name in "${created[@]}"; do
    dropdb --maintenance-db="$admin_url" -- "$name" || status=1
  done
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT
prefix="restore_integration_$(date +%s)_$$"
url_for() {
  node -e 'const u=new URL(process.argv[1]); u.pathname="/"+process.argv[2]; process.stdout.write(u.toString())' "$admin_url" "$1"
}
new_db() {
  createdb --maintenance-db="$admin_url" --template=template0 -- "$1"
  created+=("$1")
}
query() { psql -X "$(url_for "$1")" -v ON_ERROR_STOP=1 -Atc "$2"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
source_db="${prefix}_source"
new_db "$source_db"
query "$source_db" "CREATE TABLE sample(id integer PRIMARY KEY, value text NOT NULL); INSERT INTO sample VALUES(1,'trusted sample');" >/dev/null
pg_dump --format=custom --file="$scratch/trusted.dump" "$(url_for "$source_db")"
restore_to() {
  local name=$1 archive=$2
  printf "POSTGRES_MODE=native\nDATABASE_URL='%s'\n" "$(url_for "$name")" > "$scratch/env"
  printf '%s\n' "$name" | RESTORE_TARGET_IDLE=1 bash "$root_dir/scripts/restore-database.sh" "$scratch/env" "$archive" --execute > "$scratch/out" 2>&1
}
empty_db="${prefix}_empty"
new_db "$empty_db"
restore_to "$empty_db" "$scratch/trusted.dump" || { cat "$scratch/out"; fail 'empty database restoration rejected'; }
[ "$(query "$empty_db" 'SELECT value FROM sample WHERE id=1')" = 'trusted sample' ] || fail 'restored data differs'

for kind in collation textsearch table; do
  name="${prefix}_${kind}"
  new_db "$name"
  case "$kind" in
    collation) query "$name" 'CREATE COLLATION public.custom_collation FROM pg_catalog."C"' >/dev/null ;;
    textsearch) query "$name" 'CREATE TEXT SEARCH CONFIGURATION public.custom_search (COPY=pg_catalog.simple)' >/dev/null ;;
    table) query "$name" 'CREATE TABLE sentinel(id integer); INSERT INTO sentinel VALUES(7)' >/dev/null ;;
  esac
  if restore_to "$name" "$scratch/trusted.dump"; then fail "$kind-only nonempty database accepted"; fi
  [ "$(query "$name" "SELECT to_regclass('public.sample') IS NULL")" = t ] || fail 'nonempty target was modified by restore'
  grep -Fq 'target is not empty' "$scratch/out" || fail 'nonempty target failed for unrelated reason'
done

failure_source="${prefix}_failure_source"
new_db "$failure_source"
query "$failure_source" "CREATE FUNCTION public.restore_allowed() RETURNS boolean LANGUAGE sql AS 'SELECT current_setting(''application_name'') <> ''restore_failure'''; CREATE TABLE checked_data(id integer CHECK(public.restore_allowed())); INSERT INTO checked_data VALUES(1);" >/dev/null
pg_dump --format=custom --file="$scratch/failure.dump" "$(url_for "$failure_source")"
failure_target="${prefix}_failure_target"
new_db "$failure_target"
failure_url="$(url_for "$failure_target")"
failure_url="$(node -e 'const u=new URL(process.argv[1]);u.searchParams.set("application_name","restore_failure");process.stdout.write(u.toString())' "$failure_url")"
printf "POSTGRES_MODE=native\nDATABASE_URL='%s'\n" "$failure_url" > "$scratch/env"
if printf '%s\n' "$failure_target" | RESTORE_TARGET_IDLE=1 bash "$root_dir/scripts/restore-database.sh" "$scratch/env" "$scratch/failure.dump" --execute > "$scratch/out" 2>&1; then
  fail 'restore COPY constraint failure accepted'
fi
grep -Fq 'commit status is uncertain' "$scratch/out" || { cat "$scratch/out"; fail 'restore did not reach the intended failure'; }
[ "$(query "$failure_target" "SELECT to_regclass('public.checked_data') IS NULL AND to_regprocedure('public.restore_allowed()') IS NULL")" = t ] || fail 'failed restore left partial objects'
echo 'PASS: real custom archive, empty/nonempty catalogs and transaction rollback (5 scenarios)'
