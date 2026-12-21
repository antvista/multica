#!/usr/bin/env bash
set -euo pipefail
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin"
export DROP_LOG="$tmp_dir/calls" DROP_SQL="$tmp_dir/sql"
cat > "$tmp_dir/bin/psql" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "$DROP_LOG"
while IFS= read -r line; do printf '%s\n' "$line" >> "$DROP_SQL"; done
exit "${FAIL_DROP:-0}"
EOF
cat > "$tmp_dir/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf 'docker %s\n' "$*" >> "$DROP_LOG"
EOF
chmod +x "$tmp_dir/bin/psql" "$tmp_dir/bin/docker"
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
write_env() {
  printf 'POSTGRES_MODE=native\nPOSTGRES_DB=wrong_db\nDATABASE_URL=%s\n' "$1" > "$tmp_dir/env"
}
run_drop() {
  : > "$DROP_LOG"
  : > "$DROP_SQL"
  printf '%s\n' "${ANSWER:-y}" | PATH="$tmp_dir/bin:$PATH" bash "$root_dir/scripts/drop-database.sh" "$tmp_dir/env" > "$tmp_dir/out" 2>&1
}
write_env 'postgres://user:drop-secret@localhost:5544/url_db?sslmode=disable'
run_drop || fail 'native drop failed'
if grep -q '^docker ' "$DROP_LOG"; then fail 'native drop invoked Docker'; fi
grep -Fq 'Database: url_db' "$tmp_dir/out" || fail 'confirmation used POSTGRES_DB instead of URL target'
grep -Fq 'postgres://user:drop-secret@localhost:5544/postgres?sslmode=disable' "$DROP_LOG" || fail 'drop changed endpoint/options'
grep -Fq 'db_name=url_db' "$DROP_LOG" || fail 'wrong drop target'
grep -Fq 'DROP DATABASE IF EXISTS %I WITH (FORCE)' "$DROP_SQL" || fail 'drop did not preserve force/if-exists semantics'
if grep -q 'drop-secret' "$tmp_dir/out"; then fail 'drop output leaked password'; fi
ANSWER=n
status=0
run_drop || status=$?
[ "$status" -eq 2 ] && [ ! -s "$DROP_LOG" ] || fail 'cancelled drop executed or lost cancellation status'
unset ANSWER
export FAIL_DROP=1
if run_drop; then fail 'database error was accepted'; fi
if grep -q '^docker ' "$DROP_LOG"; then fail 'failed native drop fell back to Docker'; fi
unset FAIL_DROP
for name in postgres template0 template1 multica; do
  write_env "postgres://user:drop-secret@localhost:5544/$name"
  if run_drop; then fail "protected URL database $name was accepted"; fi
  [ ! -s "$DROP_LOG" ] || fail 'protected database invoked a client'
done
for url in 'postgres://user:drop-secret@remote.example:5544/url_db' 'postgres://user:drop-secret@localhost:5544/url_db?host=remote.example' 'postgres://user:drop-secret@localhost:5544/url_db?dbname=postgres' 'postgres://user:drop-secret@localhost:5544/url_db#fragment' 'not-a-url'; do
  write_env "$url"
  if run_drop; then fail 'remote or invalid URL was accepted'; fi
  [ ! -s "$DROP_LOG" ] || fail 'invalid/remote target invoked a client'
done
write_env 'postgres://user:drop-secret@localhost:5544/url_db'
if PGHOSTADDR=192.0.2.1 run_drop; then fail 'environment host address override was accepted'; fi
[ ! -s "$DROP_LOG" ] || fail 'host override invoked a client'
if PGSERVICE=other-server run_drop; then fail 'environment service override was accepted'; fi
[ ! -s "$DROP_LOG" ] || fail 'service override invoked a client'
write_env 'postgres://user:drop-secret@localhost:5544/multica'
ANSWER=n
status=0
ALLOW_MAIN_DB_DROP=1 run_drop || status=$?
[ "$status" -eq 2 ] && [ ! -s "$DROP_LOG" ] || fail 'main database override skipped confirmation'
printf 'PASS: native drop uses URL identity and preserves protections\n'
