#!/usr/bin/env bash
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_input="${1:-.env}"
if [[ "$env_input" = /* ]]; then
  env_file="$env_input"
else
  env_file="$PWD/$env_input"
fi

bash "$root_dir/scripts/drop-database.sh" "$env_file"
if ! bash "$root_dir/scripts/ensure-postgres.sh" "$env_file"; then
  exit 1
fi

set -a
# shellcheck disable=SC1090
if ! . "$env_file"; then
  exit 1
fi
set +a

printf 'Running database migrations...\n'
if ! (cd "$root_dir/server" && go run ./cmd/migrate up); then
  exit 1
fi
printf 'Database reset successfully. Use make up to start the managed environment.\n'
