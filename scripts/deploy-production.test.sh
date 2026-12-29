#!/usr/bin/env bash
# Exercise deployment with fake build tools and no real services or databases.
set -euo pipefail

root_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
tmp_dir="$(mktemp -d)"
trap 'rm -rf "$tmp_dir"' EXIT
# shellcheck source=deploy-production.sh
source "$root_dir/scripts/deploy-production.sh"

fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
require_contains() { grep -Fq -- "$2" "$1" || fail "Missing '$2' in $1"; }

fake_bin="$tmp_dir/bin"
mkdir -p "$fake_bin"
cat > "$fake_bin/go" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
if [ "$1" = build ] && [ "${!#}" = ./cmd/multica ]; then
  printf 'cli-build\n' >> "$TEST_EVENTS"
  [ "${FAKE_FAILURE:-}" != cli ] || exit 1
  while [ "$1" != -o ]; do shift; done
  printf '#!/usr/bin/env bash\nprintf "candidate-cli\\n"\n' > "$2"
  chmod +x "$2"
elif [ "$1" = build ]; then
  printf 'api-build\n' >> "$TEST_EVENTS"
  [ "${FAKE_FAILURE:-}" != api ] || exit 1
  while [ "$1" != -o ]; do shift; done
  target="$2"
  cat > "$target" <<'BIN'
#!/usr/bin/env bash
printf 'config-check\n' >> "$TEST_EVENTS"
[ "$1" = --check-config ] || exit 2
[ "$APP_ENV" = production ] && [ -z "$MULTICA_DEV_VERIFICATION_CODE" ] || exit 3
[ "${FAKE_FAILURE:-}" != config ] || { printf '[BLOCK] EMAIL_BACKEND: missing email\n'; exit 1; }
case "${FAKE_FAILURE:-}" in
  email*)
    printf '[BLOCK] EMAIL_BACKEND: missing email\n'
    blockers=1
    case "$FAKE_FAILURE" in
      email-redis) printf '[BLOCK] REDIS_CONFIG: missing Redis\n'; blockers=2 ;;
      email-jwt) printf '[BLOCK] JWT_SECRET: insecure default\n'; blockers=2 ;;
      email-signup) printf '[BLOCK] SIGNUP_POLICY: unrestricted signup\n'; blockers=2 ;;
      email-no-summary) exit 1 ;;
      email-mismatch) blockers=0 ;;
    esac
    printf 'Static configuration blockers: %s. This result is not release authorization.\n' "$blockers"
    [ "$FAKE_FAILURE" != email-exit2 ] || exit 2
    exit 1 ;;
esac
printf 'Static configuration blockers: 0. This result is not release authorization.\n'
BIN
  chmod +x "$target"
else
  printf 'migrate\n' >> "$TEST_EVENTS"
  [ "${FAKE_FAILURE:-}" != migrate ]
fi
EOF
cat > "$fake_bin/pnpm" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
printf 'web-build\n' >> "$TEST_EVENTS"
[ "$NODE_ENV" = production ] && [ "$STANDALONE" = false ] || exit 2
[ "${FAKE_FAILURE:-}" != web ] || exit 1
[ "${FAKE_FAILURE:-}" != missing-build ] || exit 0
mkdir -p "$TEST_CHECKOUT/apps/web/$NEXT_DIST_DIR"
printf 'test-build\n' > "$TEST_CHECKOUT/apps/web/$NEXT_DIST_DIR/BUILD_ID"
EOF
cat > "$fake_bin/psql" <<'EOF'
#!/usr/bin/env bash
printf 'database-check\n' >> "$TEST_EVENTS"
[ "${FAKE_FAILURE:-}" != database ]
EOF
chmod +x "$fake_bin/go" "$fake_bin/pnpm" "$fake_bin/psql"
export PATH="$fake_bin:$PATH"
unset MULTICA_VCS_INTEGRATION_ENABLED MULTICA_VCS_SECRET_KEY

prepare_fixture() {
  local case_name="$1"
  REPO_ROOT="$tmp_dir/checkout $case_name"
  TEST_CHECKOUT="$REPO_ROOT"
  TEST_EVENTS="$tmp_dir/$case_name.events"
  export TEST_CHECKOUT TEST_EVENTS
  : > "$TEST_EVENTS"
  DEV_HOME="$tmp_dir/dev-$case_name"
  ENVS_DIR="$DEV_HOME/envs"
  LOCK_DIR="$DEV_HOME/lock.d"
  DEV_TMPDIR="$tmp_dir/build-tmp-$case_name"
  DEV_PROFILES_HOME="$tmp_dir/profiles-$case_name"
  NAME=production-fixture
  DIR="$REPO_ROOT"
  ENV_FILE=.env
  OWNER=human
  CREATED_AT=2026-01-01T00:00:00Z
  TTL_HOURS=0
  EXPIRES_AT=""
  OFFSET=2
  BACKEND_PORT=18082
  FRONTEND_PORT=13002
  PORT="$BACKEND_PORT"
  DB_NAME=production_test
  DATABASE_URL="postgres://test:test@${TEST_DATABASE_HOST:-localhost}:5432/$DB_NAME?sslmode=disable"
  PROFILE=production-fixture
  WORKSPACES_ROOT="$tmp_dir/workspaces-$case_name"
  DESKTOP_RENDERER_PORT=5176
  DESKTOP_APP_SUFFIX=production-fixture
  DESKTOP_USER_DATA_DIR="$tmp_dir/desktop-$case_name"
  DESKTOP_ENV_FILE="$REPO_ROOT/apps/desktop/.env.development.local"
  RUNTIME_MODE=development
  PRODUCTION_API_BINARY=""
  PRODUCTION_WEB_DIST_DIR=""
  PRODUCTION_UPLOAD_DIR=""
  FAKE_FAILURE="${FAKE_FAILURE:-}"
  export FAKE_FAILURE
  mkdir -p "$REPO_ROOT/scripts" "$REPO_ROOT/server/data/uploads" "$REPO_ROOT/apps/web" \
    "$REPO_ROOT/node_modules" "$ENVS_DIR/$NAME/logs"
  cp "$root_dir/scripts/local-env.sh" "$REPO_ROOT/scripts/local-env.sh"
  printf 'original-avatar\n' > "$REPO_ROOT/server/data/uploads/keep.webp"
  mkdir -p "$REPO_ROOT/server/bin"
  printf 'original-cli\n' > "$REPO_ROOT/server/bin/multica"
  cat > "$REPO_ROOT/.env" <<EOF
PORT=$BACKEND_PORT
BACKEND_PORT=$BACKEND_PORT
FRONTEND_PORT=$FRONTEND_PORT
DATABASE_URL='$DATABASE_URL'
LOCAL_UPLOAD_DIR=./data/uploads
APP_ENV=development
MULTICA_DEV_VERIFICATION_CODE=888888
MULTICA_VCS_INTEGRATION_ENABLED=true
MULTICA_VCS_SECRET_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
EOF
  bind_paths
  save_manifest

  port_free() { return 0; }
  stop_component() { printf 'stop-%s\n' "$1" >> "$TEST_EVENTS"; }
  start_api() {
    [ "$RUNTIME_MODE" = production ] && [ "$APP_ENV" = production ] \
      && [ -z "$MULTICA_DEV_VERIFICATION_CODE" ] && [ -x "$PRODUCTION_API_BINARY" ] \
      || fail "API did not receive production configuration"
    [ "$PRODUCTION_UPLOAD_DIR" = "$REPO_ROOT/server/data/uploads" ] \
      || fail "Upload directory was resolved against the wrong working directory"
    local saved_enabled saved_key
    saved_enabled="$(. "$ENV_FILE"; printf '%s' "${MULTICA_VCS_INTEGRATION_ENABLED:-}")"
    saved_key="$(. "$ENV_FILE"; printf '%s' "${MULTICA_VCS_SECRET_KEY:-}")"
    [ "$saved_enabled" = "$MULTICA_VCS_INTEGRATION_ENABLED" ] && [ "$saved_key" = "$MULTICA_VCS_SECRET_KEY" ] \
      || fail "API did not receive the selected env VCS configuration"
    printf 'start-api\n' >> "$TEST_EVENTS"
  }
  start_web() {
    [ -s "$REPO_ROOT/apps/web/$PRODUCTION_WEB_DIST_DIR/BUILD_ID" ] \
      || fail "Web did not receive the candidate build"
    printf 'start-web\n' >> "$TEST_EVENTS"
  }
}

output="$tmp_dir/output"
(
  prepare_fixture success
  deploy_production
  node -e '
    const fs = require("fs");
    const actual = fs.readFileSync(process.argv[1], "utf8").trim().split("\n");
    const expected = ["api-build", "config-check", "cli-build", "web-build", "database-check", "migrate", "stop-web", "stop-api", "start-api", "start-web"];
    if (JSON.stringify(actual) !== JSON.stringify(expected)) throw new Error(JSON.stringify(actual));
  ' "$TEST_EVENTS"
  load_manifest "$NAME"
  [ "$RUNTIME_MODE" = production ] || fail "Production mode was not persisted"
  [ "$ENV_FILE" = "$REPO_ROOT/.env" ] || fail "Selected configuration was not persisted"
  [ "$(cat "$REPO_ROOT/server/data/uploads/keep.webp")" = original-avatar ] || fail "Upload was changed"
  require_contains "$REPO_ROOT/.env" 'MULTICA_DEV_VERIFICATION_CODE=888888'
  require_contains "$REPO_ROOT/server/bin/multica" 'candidate-cli'
) > "$output" 2>&1 || { cat "$output" >&2; fail "Successful deployment failed"; }
require_contains "$output" 'Production deployment ready'

(
  prepare_fixture check
  deploy_production --check
  [ "$(wc -l < "$TEST_EVENTS" | tr -d ' ')" = 2 ] || fail "--check performed deployment work"
  load_manifest "$NAME"
  [ "$RUNTIME_MODE" = development ] || fail "--check changed the active release"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Static check failed"; }
require_contains "$output" 'No services were stopped or started'

for failure in api cli config web missing-build database migrate; do
  status=0
  (
    FAKE_FAILURE="$failure"
    prepare_fixture "failure-$failure"
    deploy_production
  ) > "$output" 2>&1 || status=$?
  [ "$status" -ne 0 ] || fail "$failure was reported as success"
  events="$tmp_dir/failure-$failure.events"
  if grep -Eq '^(stop|start)-' "$events"; then fail "$failure stopped or started services"; fi
  require_contains "$tmp_dir/dev-failure-$failure/envs/production-fixture/manifest.env" 'RUNTIME_MODE=development'
  require_contains "$tmp_dir/checkout failure-$failure/server/bin/multica" 'original-cli'
done

status=0
(
  TEST_DATABASE_HOST=example.invalid
  prepare_fixture remote
  deploy_production
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Remote database was accepted"
require_contains "$output" 'existing local PostgreSQL database'
[ ! -s "$tmp_dir/remote.events" ] || fail "Remote target invoked build/database tools"

status=0
(
  prepare_fixture foreign-port
  port_free() { return 1; }
  listener_belongs_to_component() { return 1; }
  deploy_production
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Foreign listener was accepted"
require_contains "$output" 'not owned by this environment'
if grep -Eq '^(stop|start)-' "$tmp_dir/foreign-port.events"; then fail "Foreign listener was stopped"; fi

(
  prepare_fixture custom-env
  cp "$REPO_ROOT/.env" "$REPO_ROOT/production config.env"
  deploy_production --env-file "$REPO_ROOT/production config.env"
  load_manifest "$NAME"
  [ "$ENV_FILE" = "$REPO_ROOT/production config.env" ] || fail "Custom absolute env path was lost"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Custom env deployment failed"; }

status=0
(
  prepare_fixture mismatched-database
  printf 'DATABASE_URL=postgres://test:test@localhost:5432/another_database\n' >> "$REPO_ROOT/.env"
  deploy_production
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Different database was accepted"
[ ! -s "$tmp_dir/mismatched-database.events" ] || fail "Different database invoked build/database tools"

status=0
(
  prepare_fixture expiring
  TTL_HOURS=24
  save_manifest
  deploy_production
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Expiring production environment was accepted"
[ ! -s "$tmp_dir/expiring.events" ] || fail "Expiring environment invoked build tools"

status=0
(
  prepare_fixture prevent-dev
  RUNTIME_MODE=production
  save_manifest
  cmd_up
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "make up accepted an existing production deployment"
require_contains "$output" "Use 'make deploy'"

status=0
(
  FAKE_FAILURE=email
  prepare_fixture email-default
  deploy_production --check
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Email prerequisite was skipped by default"
require_contains "$output" 'Production configuration is blocked'

(
  FAKE_FAILURE=email
  prepare_fixture email-skip-check
  deploy_production --skip-email-check --check
  [ "$(wc -l < "$TEST_EVENTS" | tr -d ' ')" = 2 ] || fail "Email skip --check performed deployment work"
  load_manifest "$NAME"
  [ "$RUNTIME_MODE" = development ] || fail "Email skip --check changed runtime mode"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Explicit email skip check failed"; }
require_contains "$output" 'EMAIL_BACKEND skipped for this invocation'
require_contains "$output" 'one-time codes are printed to API logs'

(
  FAKE_FAILURE=email
  prepare_fixture email-skip-deploy
  deploy_production --skip-email-check
  require_contains "$TEST_EVENTS" 'web-build'
  require_contains "$TEST_EVENTS" 'start-api'
  require_contains "$TEST_EVENTS" 'start-web'
  load_manifest "$NAME"
  [ "$RUNTIME_MODE" = production ] || fail "Explicit email skip did not deploy production"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Explicit email skip deployment failed"; }

for failure in email-redis email-jwt email-signup email-no-summary email-mismatch email-exit2 config; do
  status=0
  (
    FAKE_FAILURE="$failure"
    prepare_fixture "skip-$failure"
    deploy_production --skip-email-check
  ) > "$output" 2>&1 || status=$?
  [ "$status" -ne 0 ] || fail "Email skip accepted $failure"
  require_contains "$output" 'Production configuration is blocked'
  if grep -Eq '^(web-build|database-check|migrate|stop-|start-)' "$tmp_dir/skip-$failure.events"; then
    fail "Email skip $failure performed deployment work"
  fi
done

set_fixture_vcs() {
  VCS_TEST_FLAG="$1" VCS_TEST_KEY="$2" node -e '
    const fs = require("fs");
    const file = process.argv[1];
    let text = fs.readFileSync(file, "utf8").replace(/^MULTICA_VCS_(?:INTEGRATION_ENABLED|SECRET_KEY)=.*\n/gm, "");
    if (process.env.VCS_TEST_FLAG !== "missing") text += "MULTICA_VCS_INTEGRATION_ENABLED=" + process.env.VCS_TEST_FLAG + "\n";
    if (process.env.VCS_TEST_KEY !== "missing") text += "MULTICA_VCS_SECRET_KEY=" + process.env.VCS_TEST_KEY + "\n";
    fs.writeFileSync(file, text);
  ' "$REPO_ROOT/.env"
}

fixture_vcs_key() {
  (set -a; . "$1"; printf '%s' "${MULTICA_VCS_SECRET_KEY:-}")
}

(
  FAKE_FAILURE=email
  prepare_fixture vcs-initialize
  set_fixture_vcs missing missing
  printf "CUSTOM_SETTING='keep value'\n" >> "$REPO_ROOT/.env"
  deploy_production --env-file .env --skip-email-check
  require_contains "$REPO_ROOT/.env" 'MULTICA_VCS_INTEGRATION_ENABLED=true'
  require_contains "$REPO_ROOT/.env" "CUSTOM_SETTING='keep value'"
  key="$(fixture_vcs_key "$REPO_ROOT/.env")"
  [ -n "$key" ] && [ "$key" = "$MULTICA_VCS_SECRET_KEY" ] || fail "Generated key was not persisted or exported"
  node -e '
    const fs = require("fs");
    const key = process.env.MULTICA_VCS_SECRET_KEY;
    if (Buffer.from(key, "base64").length !== 32 || (fs.statSync(process.argv[1]).mode & 0o777) !== 0o600) process.exit(1);
  ' "$REPO_ROOT/.env" || fail "Generated key or file permissions are invalid"
  if grep -Fq "$key" "$output"; then fail "Encryption key leaked into deployment output"; fi
  cp "$REPO_ROOT/.env" "$tmp_dir/vcs-initialized.env"
  deploy_production --env-file .env --skip-email-check
  cmp -s "$REPO_ROOT/.env" "$tmp_dir/vcs-initialized.env" || fail "Redeploy rotated or rewrote existing key"
  require_contains "$REPO_ROOT/server/bin/multica" 'candidate-cli'
) > "$output" 2>&1 || { cat "$output" >&2; fail "VCS initialization or reuse failed"; }

(
  prepare_fixture vcs-empty-switch
  set_fixture_vcs '' "'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='"
  deploy_production
  require_contains "$REPO_ROOT/.env" 'MULTICA_VCS_INTEGRATION_ENABLED=true'
  require_contains "$REPO_ROOT/.env" "MULTICA_VCS_SECRET_KEY='AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Default VCS enablement changed existing key"; }

(
  prepare_fixture vcs-disabled
  set_fixture_vcs false ''
  cp "$REPO_ROOT/.env" "$tmp_dir/vcs-disabled.env"
  deploy_production
  [ "$MULTICA_VCS_INTEGRATION_ENABLED" = false ] && [ -z "$MULTICA_VCS_SECRET_KEY" ] || fail "Explicit VCS disablement was ignored"
  cmp -s "$REPO_ROOT/.env" "$tmp_dir/vcs-disabled.env" || fail "Disabled VCS wrote configuration"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Disabled VCS deployment failed"; }

status=0
(
  prepare_fixture vcs-check-missing
  set_fixture_vcs missing missing
  cp "$REPO_ROOT/.env" "$tmp_dir/vcs-check-missing.env"
  deploy_production --check --skip-email-check
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "--check accepted a missing required VCS key"
require_contains "$output" '--check does not write configuration'
cmp -s "$tmp_dir/checkout vcs-check-missing/.env" "$tmp_dir/vcs-check-missing.env" || fail "--check initialized configuration"
[ ! -s "$tmp_dir/vcs-check-missing.events" ] || fail "Missing key --check performed build/deployment work"

(
  prepare_fixture vcs-check-default
  set_fixture_vcs missing AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
  cp "$REPO_ROOT/.env" "$tmp_dir/vcs-check-default.env"
  deploy_production --check
  cmp -s "$REPO_ROOT/.env" "$tmp_dir/vcs-check-default.env" || fail "--check persisted the default VCS switch"
  [ "$(wc -l < "$TEST_EVENTS" | tr -d ' ')" = 2 ] || fail "--check built or installed the CLI"
  require_contains "$REPO_ROOT/server/bin/multica" 'original-cli'
) > "$output" 2>&1 || { cat "$output" >&2; fail "Read-only VCS check failed"; }

for invalid_key in invalid-key YQ==; do
  status=0
  (
    prepare_fixture "vcs-invalid-$invalid_key"
    set_fixture_vcs true "$invalid_key"
    cp "$REPO_ROOT/.env" "$tmp_dir/vcs-invalid.env"
    deploy_production --skip-email-check
  ) > "$output" 2>&1 || status=$?
  [ "$status" -ne 0 ] || fail "Invalid VCS key was accepted"
  require_contains "$output" 'existing key was not changed'
  cmp -s "$tmp_dir/checkout vcs-invalid-$invalid_key/.env" "$tmp_dir/vcs-invalid.env" || fail "Invalid key was overwritten"
  [ ! -s "$tmp_dir/vcs-invalid-$invalid_key.events" ] || fail "Invalid key performed deployment work"
done

status=0
(
  prepare_fixture vcs-invalid-switch
  set_fixture_vcs enabled AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=
  deploy_production --skip-email-check
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Invalid VCS switch was accepted"
require_contains "$output" 'must be true or false'
[ ! -s "$tmp_dir/vcs-invalid-switch.events" ] || fail "Invalid switch performed deployment work"

(
  prepare_fixture vcs-selected-env
  cp "$REPO_ROOT/.env" "$REPO_ROOT/production config.env"
  set_fixture_vcs false ''
  deploy_production --env-file "$REPO_ROOT/production config.env"
  [ "$MULTICA_VCS_INTEGRATION_ENABLED" = true ] || fail "Registered env settings leaked into selected configuration"
  require_contains "$REPO_ROOT/.env" 'MULTICA_VCS_INTEGRATION_ENABLED=false'
) > "$output" 2>&1 || { cat "$output" >&2; fail "Selected VCS env configuration was not isolated"; }

(
  prepare_fixture make-forwarding
  make -n -f "$root_dir/Makefile" deploy ENV_FILE="$REPO_ROOT/.env" ARGS=--skip-email-check > "$tmp_dir/make-forwarding"
  require_contains "$tmp_dir/make-forwarding" "--env-file \"$REPO_ROOT/.env\""
  require_contains "$tmp_dir/make-forwarding" '--skip-email-check'
  [ ! -s "$TEST_EVENTS" ] || fail "Make dry run performed deployment work"
) > "$output" 2>&1 || { cat "$output" >&2; fail "Make deployment argument forwarding failed"; }

status=0
(
  prepare_fixture vcs-duplicate
  printf 'MULTICA_VCS_SECRET_KEY=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n' >> "$REPO_ROOT/.env"
  deploy_production
) > "$output" 2>&1 || status=$?
[ "$status" -ne 0 ] || fail "Duplicate VCS key assignments were accepted"
require_contains "$output" 'Duplicate MULTICA_VCS_SECRET_KEY assignments'
[ ! -s "$tmp_dir/vcs-duplicate.events" ] || fail "Duplicate configuration performed deployment work"

for failure in api cli config web database; do
  status=0
  (
    FAKE_FAILURE="$failure"
    prepare_fixture "vcs-preflight-$failure"
    set_fixture_vcs missing missing
    cp "$REPO_ROOT/.env" "$tmp_dir/vcs-preflight.env"
    deploy_production --skip-email-check
  ) > "$output" 2>&1 || status=$?
  [ "$status" -ne 0 ] || fail "Failed VCS preflight was reported as success"
  cmp -s "$tmp_dir/checkout vcs-preflight-$failure/.env" "$tmp_dir/vcs-preflight.env" || fail "$failure persisted a key before successful preflight"
  require_contains "$tmp_dir/checkout vcs-preflight-$failure/server/bin/multica" 'original-cli'
  if grep -Eq '^(stop|start)-' "$tmp_dir/vcs-preflight-$failure.events"; then fail "$failure switched services"; fi
done

printf 'PASS: production deployment checks (no real services or databases)\n'
