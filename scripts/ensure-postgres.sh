#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "Missing env file: $ENV_FILE"
  echo "Create .env from .env.example, or run 'make worktree-env' and use .env.worktree."
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

POSTGRES_DB="${POSTGRES_DB:-multica}"
POSTGRES_USER="${POSTGRES_USER:-multica}"
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-multica}"
# Managed environments pass their allocated database URL after the env file.
DATABASE_URL="${2:-${DATABASE_URL:-}}"

export PGPASSWORD="$POSTGRES_PASSWORD"

db_host=""
db_port="${POSTGRES_PORT:-5432}"
db_name="$POSTGRES_DB"

parse_database_url() {
  local rest authority hostport path port_part

  rest="${DATABASE_URL#*://}"
  rest="${rest%%\?*}"
  authority="${rest%%/*}"
  path="${rest#*/}"

  if [ "$authority" = "$rest" ]; then
    path=""
  fi

  hostport="${authority##*@}"

  if [[ "$hostport" == \[* ]]; then
    db_host="${hostport#\[}"
    db_host="${db_host%%]*}"
    port_part="${hostport#*\]}"
    if [[ "$port_part" == :* ]] && [ -n "${port_part#:}" ]; then
      db_port="${port_part#:}"
    fi
  else
    db_host="${hostport%%:*}"
    if [[ "$hostport" == *:* ]] && [ -n "${hostport##*:}" ]; then
      db_port="${hostport##*:}"
    fi
  fi

  if [ -n "$path" ]; then
    db_name="${path%%/*}"
  fi
}

if [ -n "$DATABASE_URL" ]; then
  parse_database_url
fi

is_local() {
  [ -z "$DATABASE_URL" ] || [ "$db_host" = "localhost" ] || [ "$db_host" = "127.0.0.1" ] || [ "$db_host" = "::1" ]
}

case "${POSTGRES_MODE:-auto}" in
  auto|docker) ;;
  native)
    if ! command -v psql >/dev/null 2>&1; then
      echo "Native PostgreSQL requires psql. Install the PostgreSQL client; Docker will not be started." >&2
      exit 1
    fi
    if ! command -v node >/dev/null 2>&1; then
      echo "Native PostgreSQL preflight requires Node.js to parse DATABASE_URL." >&2
      exit 1
    fi
    if ! native_connection="$(node -e '
      try {
        const url = new URL(process.argv[1]);
        if (!["postgres:", "postgresql:"].includes(url.protocol)) process.exit(1);
        const name = decodeURIComponent(url.pathname.slice(1));
        if (!name || /[\r\n\t]/.test(name)) process.exit(1);
        url.pathname = "/postgres";
        console.log(url.toString());
        console.log(name);
      } catch { process.exit(1); }
    ' "$DATABASE_URL" 2>/dev/null)"; then
      echo "Native PostgreSQL requires a valid DATABASE_URL with a database name." >&2
      exit 1
    fi
    admin_url="${native_connection%%$'\n'*}"
    db_name="${native_connection#*$'\n'}"
    if ! PGCONNECT_TIMEOUT=3 psql -X "$admin_url" -v ON_ERROR_STOP=1 -tAc 'SELECT 1' >/dev/null 2>&1; then
      echo "Native PostgreSQL is unavailable or authentication failed. Check DATABASE_URL and start the configured service; Docker will not be started." >&2
      exit 1
    fi
    if ! PGCONNECT_TIMEOUT=3 psql -X "$admin_url" -v ON_ERROR_STOP=1 -v "db_name=$db_name" >/dev/null 2>&1 <<'SQL'
SELECT format('CREATE DATABASE %I', :'db_name')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = :'db_name')
\gexec
SQL
    then
      echo "Could not ensure the native PostgreSQL database. Check database creation permissions." >&2
      exit 1
    fi
    echo "PostgreSQL ready (native)."
    exit 0
    ;;
  *)
    echo "POSTGRES_MODE must be auto, native, or docker." >&2
    exit 1
    ;;
esac

if [ "${POSTGRES_MODE:-auto}" = docker ] || is_local; then
  # ---------- Local: use Docker ----------
  echo "==> Ensuring shared PostgreSQL container is running on localhost:5432..."
  docker compose up -d postgres

  echo "==> Waiting for PostgreSQL to be ready..."
  until docker compose exec -T postgres pg_isready -U "$POSTGRES_USER" -d postgres > /dev/null 2>&1; do
    sleep 1
  done

  echo "==> Ensuring database '$POSTGRES_DB' exists..."
  db_exists="$(docker compose exec -T postgres \
    psql -U "$POSTGRES_USER" -d postgres -Atqc "SELECT 1 FROM pg_database WHERE datname = '$POSTGRES_DB'")"

  if [ "$db_exists" != "1" ]; then
    docker compose exec -T postgres \
      psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 \
      -c "CREATE DATABASE \"$POSTGRES_DB\"" \
      > /dev/null
  fi

  echo "✓ PostgreSQL ready (local Docker). Database: $POSTGRES_DB"
else
  # ---------- Remote: skip Docker, verify connectivity ----------
  echo "==> Remote database detected (host: $db_host). Skipping Docker."
  if command -v pg_isready > /dev/null 2>&1; then
    echo "==> Waiting for PostgreSQL at $db_host:$db_port to be ready..."
    until pg_isready -d "$DATABASE_URL" > /dev/null 2>&1; do
      sleep 1
    done
    echo "✓ PostgreSQL ready (remote: $db_host:$db_port). Database: $db_name"
  else
    echo "==> pg_isready not found. Skipping remote connectivity preflight."
    echo "✓ PostgreSQL configured (remote: $db_host:$db_port). Database: $db_name"
  fi
fi
