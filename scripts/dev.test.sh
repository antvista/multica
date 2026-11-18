#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
mkdir -p "$tmp_dir/bin"
export DEV_CALL_LOG="$tmp_dir/calls"
real_bash="$BASH"
ln -s "$(command -v dirname)" "$tmp_dir/bin/dirname"
cat > "$tmp_dir/bin/bash" <<'EOF'
#!/bin/bash
printf '%s\n' "$@" > "$DEV_CALL_LOG"
exit "${DEV_EXIT_STATUS:-0}"
EOF
chmod +x "$tmp_dir/bin/bash"

run_dev() {
  PATH="$tmp_dir/bin" "$real_bash" "$root_dir/scripts/dev.sh" "$@" > "$tmp_dir/out" 2>&1
}
run_dev --components api,web --ephemeral || {
  printf 'FAIL: legacy entrypoint required tools before delegating\n' >&2
  exit 1
}
printf '%s\n' "$root_dir/scripts/dev-env.sh" up --components api,web --ephemeral > "$tmp_dir/expected"
cmp "$tmp_dir/expected" "$DEV_CALL_LOG" || {
  printf 'FAIL: legacy entrypoint did not forward managed startup arguments\n' >&2
  exit 1
}
export DEV_EXIT_STATUS=7
status=0
run_dev || status=$?
[ "$status" -eq 7 ] || {
  printf 'FAIL: managed startup failure status was not preserved\n' >&2
  exit 1
}
printf 'PASS: direct dev entrypoint forwards arguments and exit status\n'
