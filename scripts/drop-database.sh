#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_input="${1:-.env}"

if [[ "$env_input" = /* ]]; then
  env_file="$env_input"
else
  env_file="$PWD/$env_input"
fi

if [ ! -f "$env_file" ]; then
  echo "Missing env file: $env_input" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$env_file"
set +a

POSTGRES_DB="${POSTGRES_DB:-}"
POSTGRES_USER="${POSTGRES_USER:-multica}"
DATABASE_URL="${DATABASE_URL:-}"

case "${POSTGRES_MODE:-auto}" in
  auto|docker) ;;
  native)
    if [ -n "${PGHOSTADDR:-}" ] || [ -n "${PGSERVICE:-}" ]; then
      echo "Refusing native database deletion: unset PGHOSTADDR and PGSERVICE so DATABASE_URL determines the connection." >&2
      exit 1
    fi
    if ! command -v node >/dev/null 2>&1 || ! command -v psql >/dev/null 2>&1; then
      echo "Native database deletion requires Node.js and psql; Docker will not be used." >&2
      exit 1
    fi
    if ! native_target="$(node -e '
      try {
        const url = new URL(process.argv[1]);
        if (!["postgres:", "postgresql:"].includes(url.protocol)) process.exit(1);
        if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) process.exit(1);
        if (url.hash || url.searchParams.has("host") || url.searchParams.has("hostaddr") || url.searchParams.has("service") || url.searchParams.has("dbname")) process.exit(1);
        const name = decodeURIComponent(url.pathname.slice(1));
        if (!name || /[\r\n\t]/.test(name)) process.exit(1);
        url.pathname = "/postgres";
        console.log(url.toString());
        console.log(name);
      } catch { process.exit(1); }
    ' "$DATABASE_URL" 2>/dev/null)"; then
      echo "Refusing native database deletion: use a valid local DATABASE_URL without connection host overrides." >&2
      exit 1
    fi
    admin_url="${native_target%%$'\n'*}"
    POSTGRES_DB="${native_target#*$'\n'}"
    ;;
  *)
    echo "POSTGRES_MODE must be auto, native, or docker." >&2
    exit 1
    ;;
esac

if [ -z "$POSTGRES_DB" ]; then
  echo "Refusing to drop a database: POSTGRES_DB is empty in $env_input." >&2
  exit 1
fi

if [ "${POSTGRES_MODE:-auto}" != native ]; then
case "$DATABASE_URL" in
  "" | *@localhost:* | *@localhost/* | *@127.0.0.1:* | *@127.0.0.1/* | *@\[::1\]:* | *@\[::1\]/*) ;;
  *)
    echo "Refusing to drop database '$POSTGRES_DB': DATABASE_URL points at a remote host." >&2
    exit 1
    ;;
esac
fi

case "$POSTGRES_DB" in
  postgres | template0 | template1)
    echo "Refusing to drop protected PostgreSQL database '$POSTGRES_DB'." >&2
    exit 1
    ;;
  multica)
    if [ "${ALLOW_MAIN_DB_DROP:-0}" != "1" ]; then
      echo "Refusing to drop the default main database 'multica'." >&2
      echo "Re-run with ALLOW_MAIN_DB_DROP=1 only if deleting the main checkout database is intentional." >&2
      exit 1
    fi
    ;;
esac

echo "Database: $POSTGRES_DB"
echo "Source:   $env_input"
echo ""
printf "Drop this database permanently? [y/N] "
if ! IFS= read -r answer; then
  answer=""
fi

case "$answer" in
  y | Y) ;;
  *)
    echo "Cancelled."
    # Callers distinguish an intentional cancellation from an execution error.
    exit 2
    ;;
esac

if [ "${POSTGRES_MODE:-auto}" = native ]; then
  if ! PGCONNECT_TIMEOUT=3 psql -X "$admin_url" -v ON_ERROR_STOP=1 -v "db_name=$POSTGRES_DB" >/dev/null 2>&1 <<'SQL'
SELECT format('DROP DATABASE IF EXISTS %I WITH (FORCE)', :'db_name')
\gexec
SQL
  then
    echo "Native database deletion failed. Check the configured service and deletion permissions." >&2
    exit 1
  fi
else
  cd "$root_dir"
  docker compose exec -T postgres \
    dropdb \
    --username "$POSTGRES_USER" \
    --maintenance-db postgres \
    --if-exists \
    --force \
    -- \
    "$POSTGRES_DB"
fi

echo "Dropped database '$POSTGRES_DB'."
