#!/usr/bin/env bash
# Deploy a production build into this checkout's existing managed environment.
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=dev-env.sh
source "$script_dir/dev-env.sh"

production_usage() {
  cat <<'EOF'
Usage: bash scripts/deploy-production.sh [--env-file PATH] [--check] [--skip-email-check]

Build Go and Next.js before replacing this checkout's managed API/Web services.
Requires an existing managed environment and an existing local PostgreSQL database.
Production configuration must pass server --check-config, including email, JWT,
controlled signup and Redis settings. Fixed development login codes are disabled.

  --env-file PATH  Use this configuration instead of the registered env file.
                  DATABASE_URL and ports must match the registered environment.
  --check          Build the config checker and run static checks only; do not
                  migrate the database, build Web or stop/start any service.
  --skip-email-check
                  Explicitly waive only EMAIL_BACKEND for this invocation.
                  JWT, signup and Redis checks remain required. Without SMTP or
                  Resend, one-time codes are printed to API logs; fixed codes
                  remain disabled. Temporary controlled use only.

After deployment: make status / make down / make deploy
No databases or uploads are deleted. No remote deployment or ingress is configured.
EOF
}

build_production_api() {
  if ! (cd "$REPO_ROOT/server" && go build \
    -ldflags "-X main.commit=$(checkout_commit)" -o "$candidate_api" ./cmd/server) \
    > "$candidate_dir/build-api.log" 2>&1; then
    die "API build failed; existing services were not stopped. Log: $candidate_dir/build-api.log"
  fi
}

check_production_config() {
  local status=0 log="$candidate_dir/config-check.log"
  "${CLEAN_ENV[@]}" "$candidate_api" --check-config > "$log" 2>&1 || status=$?
  if [ "${skip_email_check:-0}" = 1 ]; then
    warn "EMAIL_BACKEND skipped for this invocation only; all other checks remain required."
    warn "Without SMTP/Resend, one-time codes are printed to API logs; fixed codes remain disabled. Temporary controlled use only."
  fi
  if [ "$status" = 0 ]; then
    cat "$log"
    return 0
  fi
  # Only waive a complete report whose sole blocker is EMAIL_BACKEND.
  if [ "${skip_email_check:-0}" = 1 ] && [ "$status" = 1 ] && node -e '
    const fs = require("fs");
    const lines = fs.readFileSync(process.argv[1], "utf8").trimEnd().split("\n");
    const blockers = lines.filter(line => line.startsWith("[BLOCK]"));
    const summary = "Static configuration blockers: 1. This result is not release authorization.";
    if (blockers.length !== 1 || !/^\[BLOCK\] EMAIL_BACKEND: .+$/.test(blockers[0]) ||
        lines[lines.length - 1] !== summary) process.exit(1);
  ' "$log"; then
    cat "$log"
    ok "No remaining static blockers after the explicit email waiver; email delivery is not verified."
    return 0
  fi
  cat "$log" >&2
  die "Production configuration is blocked; existing services were not stopped."
}

build_production_web() {
  if [ ! -d "$REPO_ROOT/node_modules" ]; then
    (cd "$REPO_ROOT" && pnpm install --frozen-lockfile) \
      > "$candidate_dir/install.log" 2>&1 \
      || die "Dependency installation failed. Log: $candidate_dir/install.log"
  fi
  if ! (cd "$REPO_ROOT" && NODE_ENV=production STANDALONE=false \
    NEXT_DIST_DIR="$candidate_web" pnpm --filter @multica/web build) \
    > "$candidate_dir/build-web.log" 2>&1; then
    die "Web build failed; existing services were not stopped. Log: $candidate_dir/build-web.log"
  fi
  [ -s "$REPO_ROOT/apps/web/$candidate_web/BUILD_ID" ] \
    || die "Web build produced no BUILD_ID; existing services were not stopped."
}

check_production_ports() {
  local component port
  for component in api web; do
    if [ "$component" = api ]; then port="$BACKEND_PORT"; else port="$FRONTEND_PORT"; fi
    if ! port_free "$port"; then
      listener_belongs_to_component "$component" "$port" \
        || die "Port $port is not owned by this environment; refusing to replace its listener."
    fi
  done
}

deploy_production() {
  local selected_env="" check_only=0 skip_email_check=0 tool
  while [ $# -gt 0 ]; do
    case "$1" in
      --env-file)
        [ $# -ge 2 ] && [ -n "$2" ] || die "--env-file requires a path."
        selected_env="$2"; shift 2 ;;
      --check) check_only=1; shift ;;
      --skip-email-check) skip_email_check=1; shift ;;
      -h|--help) production_usage; return 0 ;;
      *) die "Unknown deployment option: $1" ;;
    esac
  done

  for tool in node go make curl pnpm psql; do
    command -v "$tool" >/dev/null 2>&1 || die "Missing prerequisite: $tool"
  done
  resolve_env_for_read ""
  [ "$DIR" = "$REPO_ROOT" ] || die "The registered environment belongs to another checkout."
  [ "${TTL_HOURS:-0}" = 0 ] || die "Production deployment cannot use an expiring environment."
  local registered_database="$DATABASE_URL" registered_backend="$BACKEND_PORT" registered_frontend="$FRONTEND_PORT"
  selected_env="${selected_env:-$ENV_FILE}"
  case "$selected_env" in /*) ;; *) selected_env="$REPO_ROOT/$selected_env" ;; esac
  [ -f "$selected_env" ] || die "Missing production configuration: $selected_env"
  load_env_file "$selected_env"
  [ "${DATABASE_URL:-}" = "$registered_database" ] \
    || die "DATABASE_URL must match the registered database; deployment does not migrate between databases."
  [ "$PORT" = "$registered_backend" ] && [ "$FRONTEND_PORT" = "$registered_frontend" ] \
    || die "Configured ports must match this environment's registered ports."
  node -e '
    try {
      const u = new URL(process.argv[1]);
      if (!["postgres:", "postgresql:"].includes(u.protocol) ||
          !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname)) process.exit(1);
    } catch { process.exit(1); }
  ' "$DATABASE_URL" || die "This script only deploys to an existing local PostgreSQL database."

  export PORT="$BACKEND_PORT" FRONTEND_PORT DATABASE_URL POSTGRES_DB="$DB_NAME"
  export APP_ENV=production NODE_ENV=production MULTICA_DEV_VERIFICATION_CODE=
  export TMPDIR="$DEV_TMPDIR" TMP="$DEV_TMPDIR" TEMP="$DEV_TMPDIR"
  mkdir -p "$DEV_TMPDIR"
  local candidate_dir candidate_api candidate_web upload_dir release
  release="$(date -u '+%Y%m%dT%H%M%SZ')-$$"
  candidate_dir="$STATE_DIR/releases/$release"
  candidate_api="$candidate_dir/server"
  candidate_web=".next/production-${NAME}/$release"
  upload_dir="$(node -e 'process.stdout.write(require("path").resolve(process.argv[1], process.argv[2]))' \
    "$REPO_ROOT/server" "${LOCAL_UPLOAD_DIR:-./data/uploads}")"
  mkdir -p "$candidate_dir"

  step "Production configuration"
  build_production_api
  check_production_config
  if [ "$check_only" = 1 ]; then
    ok "Static checks passed. No services were stopped or started; no database migrations ran."
    return 0
  fi

  check_production_ports
  step "Production Web build"
  build_production_web
  step "Existing database"
  PGCONNECT_TIMEOUT=5 psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -tAc 'SELECT 1' \
    > "$candidate_dir/database-check.log" 2>&1 \
    || die "Database is unreachable. Log: $candidate_dir/database-check.log"
  (cd "$REPO_ROOT/server" && go run ./cmd/migrate up) \
    > "$candidate_dir/migrate.log" 2>&1 \
    || die "Migrations failed; inspect their log before retrying: $candidate_dir/migrate.log"

  step "Switch managed API and Web to production"
  check_production_ports
  stop_component web
  stop_component api
  port_free "$BACKEND_PORT" && port_free "$FRONTEND_PORT" \
    || die "Ports were not released; refusing to start another instance."
  ENV_FILE="$selected_env"
  RUNTIME_MODE=production
  PRODUCTION_API_BINARY="$candidate_api"
  PRODUCTION_WEB_DIST_DIR="$candidate_web"
  PRODUCTION_UPLOAD_DIR="$upload_dir"
  save_manifest
  COMPONENTS="api web"
  start_api
  start_web
  printf '\nProduction deployment ready.\n  Web: http://localhost:%s\n  API: http://localhost:%s\n' \
    "$FRONTEND_PORT" "$BACKEND_PORT"
  printf '  Uploads: %s\n  Release logs: %s\n' "$PRODUCTION_UPLOAD_DIR" "$candidate_dir"
  printf '  Inspect: make status\n  Stop (keep data): make down\n  Redeploy: make deploy\n'
  printf '  Sign in with your configured login provider; fixed development codes are disabled.\n'
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  deploy_production "$@"
fi
