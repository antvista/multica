#!/usr/bin/env bash
set -euo pipefail
root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
cd "$tmp_dir"
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
export POSTGRES_MODE=native
export DATABASE_URL='postgresql://custom:p%24%26ss@localhost:5544/original?sslmode=disable&application_name=worktree'
WORKTREE_NAME='Test Branch' bash "$root_dir/scripts/init-worktree-env.sh" native.env > output
(
  set -a
  source ./native.env
  set +a
  [ "$POSTGRES_MODE" = native ] || fail 'native mode was not persisted'
  [ "$POSTGRES_PORT" = 5544 ] || fail 'native port was reset'
  [ "$POSTGRES_USER" = custom ] || fail 'native user was reset'
  [ "$POSTGRES_PASSWORD" = 'p$&ss' ] || fail 'native password was reset or shell-expanded'
  node -e '
    const url = new URL(process.env.DATABASE_URL);
    if (url.protocol !== "postgresql:" || url.username !== "custom" || url.password !== "p%24%26ss" || url.port !== "5544") process.exit(1);
    if (url.pathname !== "/" + process.env.POSTGRES_DB || !process.env.POSTGRES_DB.startsWith("multica_test_branch_")) process.exit(1);
    if (url.search !== "?sslmode=disable&application_name=worktree") process.exit(1);
  ' || fail 'native URL did not preserve endpoint/options with isolated database'
)
cat > consumer.mk <<EOF
export
verify:
	@node -e 'const u = new URL(process.env.DATABASE_URL); if (u.port !== "5544" || u.search !== "?sslmode=disable&application_name=worktree" || process.env.POSTGRES_PASSWORD !== "p" + String.fromCharCode(36) + "&ss") process.exit(1)'
EOF
make --no-print-directory -f "$root_dir/Makefile" -f consumer.mk ENV_FILE=native.env verify || fail 'Make consumer changed generated URL'
node --input-type=module -e '
  import { createRequire } from "node:module";
  import fs from "node:fs";
  const require = createRequire(process.argv[1] + "/package.json");
  const env = require("dotenv").parse(fs.readFileSync("native.env"));
  const url = new URL(env.DATABASE_URL);
  if (url.port !== "5544" || url.search !== "?sslmode=disable&application_name=worktree") process.exit(1);
' "$root_dir" || fail 'dotenv consumer changed generated URL'
if grep -Eq 'p%24%26ss|p\$&ss' output; then fail 'generation output leaked credentials'; fi
cp native.env before.env
if bash "$root_dir/scripts/init-worktree-env.sh" native.env > output 2>&1; then fail 'existing env was overwritten'; fi
cmp native.env before.env || fail 'refused overwrite changed file'
FORCE=1 WORKTREE_NAME=other bash "$root_dir/scripts/init-worktree-env.sh" native.env > output
for url in '' not-a-url 'postgres://localhost/db?dbname=other' 'postgres://localhost/db#fragment'; do
  if DATABASE_URL="$url" bash "$root_dir/scripts/init-worktree-env.sh" invalid.env > output 2>&1; then fail 'invalid native URL accepted'; fi
  [ ! -e invalid.env ] || fail 'invalid native URL left generated env'
done
DATABASE_URL='postgres://localhost:5544/original' bash "$root_dir/scripts/init-worktree-env.sh" peer.env > output
(
  source ./peer.env
  [ -z "$POSTGRES_USER" ] && [ -z "$POSTGRES_PASSWORD" ] || fail 'peer connection gained invented credentials'
)
POSTGRES_MODE=auto bash "$root_dir/scripts/init-worktree-env.sh" auto.env > output
(
  source ./auto.env
  [ "$POSTGRES_PORT" = 5432 ] && [ "$POSTGRES_USER" = multica ] || fail 'legacy defaults changed'
)
printf 'PASS: worktree native connection inheritance and overwrite protection\n'
