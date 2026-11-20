#!/usr/bin/env bash
set -euo pipefail
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin"
export RESTORE_LOG="$tmp_dir/events"
cat > "$tmp_dir/bin/pg_restore" <<'EOF'
#!/usr/bin/env bash
printf 'pg_restore %s\n' "$*" >> "$RESTORE_LOG"
if [[ " $* " = *' --list '* ]]; then exit "${FAIL_ARCHIVE:-0}"; fi
exit "${FAIL_RESTORE:-0}"
EOF
cat > "$tmp_dir/bin/psql" <<'EOF'
#!/usr/bin/env bash
printf 'psql %s\n' "$*" >> "$RESTORE_LOG"
while IFS= read -r line; do :; done
if [ "${FAIL_PROBE:-0}" = 1 ]; then exit 1; fi
printf '%s\n' "${TARGET_EMPTY:-t}"
EOF
cat > "$tmp_dir/bin/docker" <<'EOF'
#!/usr/bin/env bash
printf 'docker\n' >> "$RESTORE_LOG"
exit 1
EOF
chmod +x "$tmp_dir/bin/pg_restore" "$tmp_dir/bin/psql" "$tmp_dir/bin/docker"
printf PGDMPfixture > "$tmp_dir/trusted.dump"
write_env() {
  printf "POSTGRES_MODE=native\nPOSTGRES_DB=wrong_db\nDATABASE_URL='%s'\n" "$1" > "$tmp_dir/env"
}
write_env 'postgres://restore:restore-secret@localhost:5544/restore_test?sslmode=disable'
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
run_restore() {
  : > "$RESTORE_LOG"
  printf '%s\n' "${ANSWER:-restore_test}" | PATH="$tmp_dir/bin:$PATH" bash "$root_dir/scripts/restore-database.sh" "$tmp_dir/env" "$tmp_dir/trusted.dump" "$@" > "$tmp_dir/out" 2>&1
}
run_restore || fail 'default archive check failed'
if grep -Eq '^psql|--dbname|^docker' "$RESTORE_LOG"; then fail 'default check contacted database'; fi
if run_restore --execute; then fail 'restore accepted unconfirmed target isolation'; fi
if grep -Eq '^psql|--dbname' "$RESTORE_LOG"; then fail 'unconfirmed target isolation contacted database'; fi
export RESTORE_TARGET_IDLE=1
run_restore --execute || fail 'empty target restore failed'
grep -Fq -- '--single-transaction --exit-on-error --no-owner --no-privileges' "$RESTORE_LOG" || fail 'restore omitted transaction/error/ownership policy'
grep -Fq 'postgres://restore:restore-secret@localhost:5544/restore_test?sslmode=disable' "$RESTORE_LOG" || fail 'restore used wrong connection'
if grep -Eq -- '--clean|--create|^docker' "$RESTORE_LOG"; then fail 'restore used destructive flags or Docker'; fi
if grep -q restore-secret "$tmp_dir/out"; then fail 'restore output exposed credentials'; fi
ANSWER=no
status=0
run_restore --execute || status=$?
[ "$status" -eq 2 ] || fail 'wrong confirmation was accepted'
if grep -Eq '^psql|--dbname' "$RESTORE_LOG"; then fail 'cancellation contacted database'; fi
unset ANSWER
for setting in TARGET_EMPTY=f FAIL_PROBE=1 FAIL_RESTORE=1 FAIL_ARCHIVE=1; do
  export "$setting"
  if run_restore --execute; then fail "$setting was accepted"; fi
  if grep -Eq 'Restore completed|transaction was not committed' "$tmp_dir/out"; then fail 'failure claimed a definite commit outcome'; fi
  if [[ "$setting" != FAIL_RESTORE=* ]] && grep -q -- '--dbname' "$RESTORE_LOG"; then fail 'restore ran after failed validation'; fi
  unset "${setting%%=*}"
done
for url in 'postgres://localhost/postgres' 'postgres://localhost/multica' 'postgres://localhost/normal_db' 'postgres://remote.example/restore_test' 'postgres://localhost/restore_test?dbname=other' 'postgres://localhost/restore_test#fragment'; do
  write_env "$url"
  if run_restore --execute; then fail 'unsupported target was accepted'; fi
  [ ! -s "$RESTORE_LOG" ] || fail 'unsupported target invoked a client'
done
printf 'PASS: restricted restore check, confirmation and failures\n'
