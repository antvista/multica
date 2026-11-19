#!/usr/bin/env bash
set -euo pipefail

ENV_FILE="${1:-.env.worktree}"

if [ -f "$ENV_FILE" ] && [ "${FORCE:-0}" != "1" ]; then
  echo "Refusing to overwrite existing $ENV_FILE. Re-run with FORCE=1 if you want to regenerate it."
  exit 1
fi

worktree_name="${WORKTREE_NAME:-$(basename "$PWD")}"
slug="$(printf '%s' "$worktree_name" | tr '[:upper:]' '[:lower:]' | sed 's/[^a-z0-9]/_/g; s/__*/_/g; s/^_//; s/_$//')"
if [ -z "$slug" ]; then
  slug="multica"
fi

hash_value="$(printf '%s' "$PWD" | cksum | awk '{print $1}')"
offset=$((hash_value % 1000))

postgres_db="multica_${slug}_${offset}"
postgres_port=5432
postgres_user=multica
postgres_password=multica
postgres_mode="${POSTGRES_MODE:-auto}"
database_url="postgres://multica:multica@localhost:${postgres_port}/${postgres_db}?sslmode=disable"
case "$postgres_mode" in
  auto|docker) ;;
  native)
    if ! command -v node >/dev/null 2>&1; then
      echo "Native worktree configuration requires Node.js." >&2
      exit 1
    fi
    if ! connection="$(node -e '
      try {
        const url = new URL(process.argv[1]);
        if (!["postgres:", "postgresql:"].includes(url.protocol) || !url.hostname || !url.pathname.slice(1) || url.hash) process.exit(1);
        if (url.searchParams.has("dbname")) process.exit(1);
        const user = decodeURIComponent(url.username);
        const password = decodeURIComponent(url.password);
        if (/[\r\n]/.test(user + password)) process.exit(1);
        url.pathname = "/" + process.argv[2];
        console.log(url.toString());
        console.log(url.port || "5432");
        console.log(user);
        console.log(password);
        console.log("END");
      } catch { process.exit(1); }
    ' "${DATABASE_URL:-}" "$postgres_db" 2>/dev/null)"; then
      echo "Native worktree configuration requires a valid DATABASE_URL without database overrides or fragments." >&2
      exit 1
    fi
    connection="${connection%$'\n'END}"
    database_url="${connection%%$'\n'*}"
    connection="${connection#*$'\n'}"
    postgres_port="${connection%%$'\n'*}"
    connection="${connection#*$'\n'}"
    postgres_user="${connection%%$'\n'*}"
    postgres_password="${connection#*$'\n'}"
    ;;
  *) echo "POSTGRES_MODE must be auto, native, or docker." >&2; exit 1 ;;
esac
backend_port=$((18080 + offset))
frontend_port=$((13000 + offset))
frontend_origin="http://localhost:${frontend_port}"
if [ "$postgres_mode" = native ]; then
  database_url_assignment="'${database_url//\'/%27}'"
else
  database_url_assignment="$database_url"
fi

cat > "$ENV_FILE" <<EOF
POSTGRES_MODE=${postgres_mode}
POSTGRES_DB=${postgres_db}
POSTGRES_USER=$(printf '%q' "$postgres_user")
POSTGRES_PASSWORD=$(printf '%q' "$postgres_password")
POSTGRES_PORT=${postgres_port}
DATABASE_URL=${database_url_assignment}

PORT=${backend_port}
JWT_SECRET=change-me-in-production
MULTICA_DEV_VERIFICATION_CODE=888888
MULTICA_SERVER_URL=ws://localhost:${backend_port}/ws
MULTICA_PUBLIC_URL=http://localhost:${backend_port}
MULTICA_APP_URL=${frontend_origin}

GOOGLE_CLIENT_ID=
GOOGLE_CLIENT_SECRET=
GOOGLE_REDIRECT_URI=${frontend_origin}/auth/callback

FRONTEND_PORT=${frontend_port}
FRONTEND_ORIGIN=${frontend_origin}
NEXT_PUBLIC_API_URL=http://localhost:${backend_port}
NEXT_PUBLIC_WS_URL=ws://localhost:${backend_port}/ws
EOF

echo "Generated $ENV_FILE for worktree '$worktree_name'"
echo "  Shared Postgres: localhost:${postgres_port}"
echo "  Database: ${postgres_db}"
echo "  Backend:  http://localhost:${backend_port}"
echo "  Frontend: ${frontend_origin}"
echo ""
echo "Next steps:"
echo "  make setup-worktree"
echo "  make start-worktree"
