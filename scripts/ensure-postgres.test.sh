#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin" "$tmp_dir/no-psql"
export CALL_LOG="$tmp_dir/calls"
export SQL_LOG="$tmp_dir/sql"
real_bash="$BASH"
real_node="$(command -v node)"
for dir in "$tmp_dir/bin" "$tmp_dir/no-psql"; do
  ln -s "$real_bash" "$dir/bash"
  ln -s "$real_node" "$dir/node"
  cat > "$dir/docker" <<'EOF'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$CALL_LOG"
case "$*" in
  *psql*) printf '1\n' ;;
esac
EOF
  chmod +x "$dir/docker"
done
cat > "$tmp_dir/bin/psql" <<'EOF'
#!/usr/bin/env bash
printf 'psql %s\n' "$*" >> "$CALL_LOG"
if [ "${FAIL_PSQL:-0}" = 1 ]; then exit 1; fi
if [ "${PSQLRC_RECONNECT:-0}" = 1 ] && [[ " $* " != *' -X '* ]]; then exit 1; fi
if [ "${FAIL_CREATE:-0}" = 1 ] && [[ "$*" != *SELECT* ]]; then exit 1; fi
case "$*" in
  *SELECT*) printf '1\n' ;;
  *) while IFS= read -r line; do printf '%s\n' "$line" >> "$SQL_LOG"; done ;;
esac
EOF
chmod +x "$tmp_dir/bin/psql"

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
write_env() {
  printf 'POSTGRES_MODE=%s\nPOSTGRES_DB=wrong_database\nDATABASE_URL=%s\n' "$1" "$2" > "$tmp_dir/env"
}
run_check() {
  : > "$CALL_LOG"
  : > "$SQL_LOG"
  PATH="$tmp_dir/${BIN_SET:-bin}" "$real_bash" "$root_dir/scripts/ensure-postgres.sh" "$tmp_dir/env" "$@" > "$tmp_dir/out" 2>&1
}
no_docker() {
  if grep -q '^docker ' "$CALL_LOG"; then fail "native mode invoked Docker"; fi
}

write_env native 'postgres://user:secret@localhost:5544/worktree_db?sslmode=disable'
run_check || fail 'native connection failed'
no_docker
grep -Fq 'postgres://user:secret@localhost:5544/postgres?sslmode=disable' "$CALL_LOG" || fail 'admin connection changed endpoint or options'
grep -Fq 'db_name=worktree_db' "$CALL_LOG" || fail 'database name did not come from DATABASE_URL'
grep -Fq '\gexec' "$SQL_LOG" || fail 'native mode did not ensure the target database'
if grep -q 'secret' "$tmp_dir/out"; then fail 'native output leaked password'; fi

run_check 'postgres://user:secret@localhost:5544/allocated_db?sslmode=disable' || fail 'allocated connection failed'
grep -Fq 'db_name=allocated_db' "$CALL_LOG" || fail 'env file overwrote allocated database'

export PSQLRC_RECONNECT=1
run_check || fail 'user psql startup configuration changed native preflight'
no_docker
unset PSQLRC_RECONNECT
export FAIL_CREATE=1
if run_check; then fail 'native database creation failure was accepted'; fi
no_docker
unset FAIL_CREATE

export FAIL_PSQL=1
if run_check; then fail 'native connection failure was accepted'; fi
no_docker
unset FAIL_PSQL
BIN_SET=no-psql
if run_check; then fail 'missing psql was accepted'; fi
no_docker
unset BIN_SET

write_env native ''
if run_check; then fail 'missing native DATABASE_URL was accepted'; fi
no_docker
write_env invalid 'postgres://user:secret@localhost:5544/worktree_db'
if run_check; then fail 'invalid mode was accepted'; fi
no_docker

write_env docker 'postgres://user:secret@localhost:5544/worktree_db'
run_check || fail 'explicit Docker mode failed'
grep -q '^docker compose up -d postgres$' "$CALL_LOG" || fail 'explicit Docker mode did not start container'

run_managed() {
  : > "$CALL_LOG"
  : > "$SQL_LOG"
  (
    source "$root_dir/scripts/dev-env.sh"
    export PATH="$tmp_dir/bin:$PATH"
    REPO_ROOT="$root_dir"
    ENV_FILE="$tmp_dir/env"
    DATABASE_URL='postgres://user:secret@localhost:5544/managed_db?sslmode=disable'
    POSTGRES_DB=managed_db
    export POSTGRES_MODE
    ensure_database
  ) > "$tmp_dir/out" 2>&1
}
write_env native 'postgres://user:secret@localhost:5544/source_db?sslmode=disable'
POSTGRES_MODE=native
run_managed || fail 'managed native preflight failed'
no_docker
grep -Fq 'db_name=managed_db' "$CALL_LOG" || fail 'managed native preflight bypassed allocated database handling'
export FAIL_PSQL=1
if run_managed; then fail 'managed native connection failure was accepted'; fi
no_docker
unset FAIL_PSQL
POSTGRES_MODE=docker
write_env docker 'postgres://user:secret@localhost:5544/source_db'
run_managed || fail 'managed Docker preflight failed'
grep -q '^docker compose up -d postgres$' "$CALL_LOG" || fail 'managed Docker mode used native probe instead'

(
  source "$root_dir/scripts/dev-env.sh"
  lsof() { return 0; }
  DATABASE_URL='postgres://user:diagnostic-secret@localhost:5544/managed_db?token=query-secret'
  POSTGRES_MODE=native
  POSTGRES_PORT=5544
  diagnose_database
) > "$tmp_dir/diagnostic" 2>&1
if grep -Eq 'diagnostic-secret|query-secret|postgresql@17|brew services stop' "$tmp_dir/diagnostic"; then
  fail 'database diagnostic exposes credentials or recommends stopping native PostgreSQL'
fi
grep -Fq 'POSTGRES_MODE=native' "$tmp_dir/diagnostic" || fail 'database diagnostic omits mode'
grep -Fq '5544' "$tmp_dir/diagnostic" || fail 'database diagnostic omits configured port'

printf 'PASS: PostgreSQL mode checks and native no-Docker failures\n'
