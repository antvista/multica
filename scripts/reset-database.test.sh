#!/usr/bin/env bash
set -euo pipefail
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/repo/scripts" "$tmp_dir/repo/server" "$tmp_dir/bin"
export RESET_LOG="$tmp_dir/events"
cp "$root_dir/scripts/drop-database.sh" "$tmp_dir/repo/scripts/"
if [ ! -f "$root_dir/scripts/reset-database.sh" ]; then
  echo 'FAIL: reset-database entrypoint is missing' >&2
  exit 1
fi
cp "$root_dir/scripts/reset-database.sh" "$tmp_dir/repo/scripts/"
cat > "$tmp_dir/repo/scripts/ensure-postgres.sh" <<'EOF'
#!/usr/bin/env bash
printf 'ensure\n' >> "$RESET_LOG"
exit "${FAIL_ENSURE:-0}"
EOF
cat > "$tmp_dir/bin/psql" <<'EOF'
#!/usr/bin/env bash
printf 'drop\n' >> "$RESET_LOG"
while IFS= read -r line; do :; done
exit "${FAIL_DROP:-0}"
EOF
cat > "$tmp_dir/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf 'docker\n' >> "$RESET_LOG"
exit 1
EOF
cat > "$tmp_dir/bin/go" <<'EOF'
#!/usr/bin/env bash
printf 'migrate %s\n' "$*" >> "$RESET_LOG"
[ "$DATABASE_URL" = 'postgres://user:secret@localhost:5544/url_db?sslmode=disable' ] || exit 8
exit "${FAIL_MIGRATE:-0}"
EOF
chmod +x "$tmp_dir/bin/psql" "$tmp_dir/bin/docker" "$tmp_dir/bin/go"
cat > "$tmp_dir/env" <<'EOF'
POSTGRES_MODE=native
POSTGRES_DB=wrong_db
DATABASE_URL='postgres://user:secret@localhost:5544/url_db?sslmode=disable'
EOF
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
run_reset() {
  : > "$RESET_LOG"
  printf '%s\n' "${ANSWER:-y}" | PATH="$tmp_dir/bin:$PATH" bash "$tmp_dir/repo/scripts/reset-database.sh" "$tmp_dir/env" > "$tmp_dir/out" 2>&1
}
run_reset || fail 'native reset failed'
printf 'drop\nensure\nmigrate run ./cmd/migrate up\n' > "$tmp_dir/expected"
cmp "$RESET_LOG" "$tmp_dir/expected" || fail 'reset did not drop, ensure and migrate in order'
grep -Fq 'Database: url_db' "$tmp_dir/out" || fail 'reset confirmed wrong database'
if grep -q secret "$tmp_dir/out"; then fail 'reset leaked connection credentials'; fi
ANSWER=n
status=0
run_reset || status=$?
[ "$status" -eq 2 ] && [ ! -s "$RESET_LOG" ] || fail 'cancelled reset continued or lost exit 2'
cp "$root_dir/Makefile" "$tmp_dir/repo/Makefile"
if ! printf 'n\n' | PATH="$tmp_dir/bin:$PATH" make --no-print-directory -C "$tmp_dir/repo" db-reset ENV_FILE="$tmp_dir/env" > "$tmp_dir/out" 2>&1; then
  fail 'make db-reset treated cancellation as an error'
fi
[ ! -s "$RESET_LOG" ] || fail 'cancelled Make target called a client'
unset ANSWER
for stage in DROP ENSURE MIGRATE; do
  export "FAIL_${stage}=1"
  if run_reset; then fail "$stage failure was accepted"; fi
  case "$stage" in
    DROP) printf 'drop\n' > "$tmp_dir/expected" ;;
    ENSURE) printf 'drop\nensure\n' > "$tmp_dir/expected" ;;
    MIGRATE) printf 'drop\nensure\nmigrate run ./cmd/migrate up\n' > "$tmp_dir/expected" ;;
  esac
  cmp "$RESET_LOG" "$tmp_dir/expected" || fail "$stage failure continued to a later stage"
  if grep -q 'reset successfully' "$tmp_dir/out"; then fail 'failed reset claimed success'; fi
  unset "FAIL_${stage}"
done
for stage in ENSURE MIGRATE; do
  export "FAIL_${stage}=2"
  if printf 'y\n' | PATH="$tmp_dir/bin:$PATH" make --no-print-directory -C "$tmp_dir/repo" db-reset ENV_FILE="$tmp_dir/env" > "$tmp_dir/out" 2>&1; then
    fail "$stage exit 2 was mistaken for cancellation"
  fi
  unset "FAIL_${stage}"
done
sed 's@/url_db?sslmode=disable@/postgres?sslmode=disable@' "$tmp_dir/env" > "$tmp_dir/protected"
mv "$tmp_dir/protected" "$tmp_dir/env"
if run_reset; then fail 'protected target was reset'; fi
[ ! -s "$RESET_LOG" ] || fail 'protected reset called a client'
printf 'PASS: native reset order, confirmation and failure boundaries\n'
