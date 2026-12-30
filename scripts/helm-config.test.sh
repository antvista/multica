#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CHART_DIR="$ROOT_DIR/deploy/helm/multica"

require_rendered_value() {
  local rendered=$1
  local expected=$2

  if ! grep -Fq "$expected" <<<"$rendered"; then
    echo "Missing expected Helm-rendered config value:"
    echo "  $expected"
    exit 1
  fi
}

reject_rendered_value() {
  local rendered=$1
  local forbidden=$2

  if grep -Fq "$forbidden" <<<"$rendered"; then
    echo "Forbidden Helm-rendered config value:"
    echo "  $forbidden"
    exit 1
  fi
}

helm lint "$CHART_DIR"

default_config="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/configmap.yaml
)"
require_rendered_value "$default_config" 'MULTICA_VCS_INTEGRATION_ENABLED: "true"'
require_rendered_value "$default_config" 'MULTICA_CLOUD_URL: ""'
require_rendered_value "$default_config" 'MULTICA_DATABASE_STARTUP_TIMEOUT: "3m"'
require_rendered_value "$default_config" 'MULTICA_DATABASE_CONNECT_TIMEOUT: "5s"'

require_rendered_value "$default_config" 'MAINTENANCE_PORT: ""'
maintenance_config="$(helm template multica "$CHART_DIR" --show-only templates/configmap.yaml --set-string backend.config.maintenancePort=6061)"
require_rendered_value "$maintenance_config" 'MAINTENANCE_PORT: "6061"'
maintenance_backend="$(helm template multica "$CHART_DIR" --show-only templates/backend.yaml --set-string backend.config.maintenancePort=6061)"
reject_rendered_value "$maintenance_backend" 'containerPort: 6061'
reject_rendered_value "$maintenance_backend" 'port: 6061'

default_backend="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/backend.yaml
)"
require_rendered_value "$default_backend" 'failureThreshold: 60'
liveness_block="$(sed -n '/livenessProbe:/,/resources:/p' <<<"$default_backend")"
require_rendered_value "$liveness_block" 'path: /health'
reject_rendered_value "$liveness_block" 'path: /healthz'
reject_rendered_value "$default_backend" 'SSL_CERT_DIR'
reject_rendered_value "$default_backend" 'extra-ca-certs'

# `helm upgrade --reuse-values` from a chart that predates extraCACerts renders
# without the key at all; that must still render, with no extra trust.
legacy_backend="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/backend.yaml \
    --set backend.extraCACerts=null
)"
reject_rendered_value "$legacy_backend" 'SSL_CERT_DIR'

extra_ca_backend="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/backend.yaml \
    --set backend.extraCACerts.configMap=internal-ca
)"
require_rendered_value "$extra_ca_backend" 'value: /etc/ssl/certs:/etc/multica/ca-certs'
require_rendered_value "$extra_ca_backend" 'mountPath: /etc/multica/ca-certs'
require_rendered_value "$extra_ca_backend" 'name: internal-ca'
require_rendered_value "$extra_ca_backend" 'mountPath: /app/data/uploads'

disabled_config="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/configmap.yaml \
    --set backend.config.vcsIntegrationEnabled=false
)"
require_rendered_value "$disabled_config" 'MULTICA_VCS_INTEGRATION_ENABLED: "false"'

capacity_config="$(
  helm template multica "$CHART_DIR" \
    --show-only templates/configmap.yaml \
    --set-string backend.config.cloud.url=https://multica-cloud.internal
)"
require_rendered_value "$capacity_config" 'MULTICA_CLOUD_URL: "https://multica-cloud.internal"'

oidc_config="$(helm template multica "$CHART_DIR" --show-only templates/configmap.yaml \
  --set-string backend.config.oidcIssuerUrl=https://login.example.com \
  --set-string backend.config.oidcClientId=multica \
  --set-string backend.config.oidcRedirectUri=https://tasks.example.com/auth/oidc/callback \
  --set-string backend.config.redisUrl=redis://cache:6379/0 \
  --set backend.config.redisClusterMode=true)"
require_rendered_value "$oidc_config" 'OIDC_ISSUER_URL: "https://login.example.com"'
require_rendered_value "$oidc_config" 'OIDC_CLIENT_ID: "multica"'
require_rendered_value "$oidc_config" 'OIDC_REDIRECT_URI: "https://tasks.example.com/auth/oidc/callback"'
require_rendered_value "$oidc_config" 'REDIS_URL: "redis://cache:6379/0"'
require_rendered_value "$oidc_config" 'REDIS_CLUSTER_MODE: "true"'
reject_rendered_value "$oidc_config" 'OIDC_CLIENT_SECRET:'
reject_rendered_value "$oidc_config" 'JWT_SECRET:'

for component in backend frontend postgres; do
  private_image_config="$(helm template multica "$CHART_DIR" --show-only "templates/$component.yaml" \
    --set-string 'imagePullSecrets[0].name=private-registry')"
  require_rendered_value "$private_image_config" 'imagePullSecrets:'
  require_rendered_value "$private_image_config" 'name: private-registry'
done
reject_rendered_value "$default_backend" 'imagePullSecrets:'
reject_rendered_value "$default_backend" 'initContainers:'

production_backend="$(helm template multica "$CHART_DIR" --show-only templates/backend.yaml \
  --set backend.configCheck.enabled=true \
  --set-string 'ingress.tls[0].secretName=precreated-tls' \
  --set-string existingSecret=precreated-app)"
require_rendered_value "$production_backend" 'initContainers:'
require_rendered_value "$production_backend" 'command: ["/app/server", "--check-config"]'
require_rendered_value "$production_backend" 'name: precreated-app'
require_rendered_value "$production_backend" 'name: DATABASE_URL'
external_production_backend="$(helm template multica "$CHART_DIR" --show-only templates/backend.yaml \
  --set backend.configCheck.enabled=true --set postgres.external.enabled=true \
  --set-string 'ingress.tls[0].secretName=precreated-tls')"
reject_rendered_value "$external_production_backend" 'name: DATABASE_URL'
if helm template multica "$CHART_DIR" --set backend.configCheck.enabled=true >/dev/null 2>&1; then
  echo 'Production config check accepted missing TLS ingress' >&2
  exit 1
fi

legacy_config="$(helm template multica "$CHART_DIR" --show-only templates/configmap.yaml \
  --set backend.config.oidcIssuerUrl=null --set backend.config.redisUrl=null)"
require_rendered_value "$legacy_config" 'OIDC_ISSUER_URL: ""'
require_rendered_value "$legacy_config" 'REDIS_URL: ""'

echo "helm config rendering ok"
