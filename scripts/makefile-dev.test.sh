#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

assert_same_start() {
  local label=$1
  shift
  local expected actual
  expected="$(make --no-print-directory -n up "$@")"
  actual="$(make --no-print-directory -n dev "$@")"
  if [ "$actual" != "$expected" ]; then
    printf 'FAIL: %s\nExpected:\n%s\nObserved:\n%s\n' "$label" "$expected" "$actual" >&2
    exit 1
  fi
}

assert_same_start "default managed environment"
assert_same_start "component selection" C=api,web,daemon
assert_same_start "lifecycle options" C=desktop ARGS=--ephemeral

db_up="$(make --no-print-directory -n db-up ENV_FILE=.env.example)"
if [[ "$db_up" != *'bash scripts/ensure-postgres.sh ".env.example"'* ]]; then
  printf 'FAIL: db-up bypassed database mode preflight:\n%s\n' "$db_up" >&2
  exit 1
fi

db_reset="$(make --no-print-directory -n db-reset ENV_FILE=.env.example)"
if [[ "$db_reset" != *'bash scripts/reset-database.sh ".env.example"'* ]] || [[ "$db_reset" == *'compose exec'* ]]; then
  printf 'FAIL: db-reset bypassed the mode-aware reset entrypoint:\n%s\n' "$db_reset" >&2
  exit 1
fi

db_restore="$(make --no-print-directory -n db-restore ENV_FILE=.env.example BACKUP=trusted.dump)"
if [[ "$db_restore" != *'bash scripts/restore-database.sh ".env.example" "trusted.dump" --check'* ]]; then
  printf 'FAIL: db-restore did not default to file-only validation\n' >&2
  exit 1
fi

printf 'PASS: managed dev entrypoint and mode-aware database targets\n'
