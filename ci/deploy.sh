#!/bin/sh
set -eu
set +x

[ "${1:-}" = deploy ] && [ "$#" = 1 ] || { echo 'Usage: sh ci/deploy.sh deploy' >&2; exit 2; }
[ "${DEPLOY_PRODUCTION:-false}" = true ] || { echo 'Production deployment is not authorized' >&2; exit 1; }
: "${TARGET_NAMESPACE:?}" "${APP_NAME:?}" "${BUILD_COMPONENT:?}" "${BUILD_NUMBER:?}"
: "${IMAGE_PULL_SECRET:?}" "${TLS_SECRET_NAME:?}" "${DEPLOY_DIR:?}" "${DEPLOY_ROOT:?}" "${SERVER_PORT:?}"
case "$BUILD_COMPONENT" in backend|frontend) ;; *) echo 'Invalid BUILD_COMPONENT' >&2; exit 1;; esac
case "$TARGET_NAMESPACE" in ops|default|kube-*) echo 'Independent application namespace required' >&2; exit 1;; esac
case "$DEPLOY_DIR" in "$DEPLOY_ROOT/multica-native-$BUILD_COMPONENT-$BUILD_NUMBER") ;; *) echo 'Invalid DEPLOY_DIR' >&2; exit 1;; esac
[ -f "$DEPLOY_DIR/manifest.json" ] || { echo 'Native deployment manifest missing' >&2; exit 1; }
for name in "$TARGET_NAMESPACE" "$APP_NAME"; do
    case "$name" in -*|*-|*[!a-z0-9-]*) echo 'Invalid application target' >&2; exit 1;; esac
done
if [ "$BUILD_COMPONENT" = backend ]; then
    case "${POSTGRES_MODE:-external}" in external|builtin) ;; *) echo 'Invalid POSTGRES_MODE' >&2; exit 1;; esac
fi

ROLLOUT_TIMEOUT_SECONDS=${ROLLOUT_TIMEOUT_SECONDS:-600}
case "$ROLLOUT_TIMEOUT_SECONDS" in
    *[!0-9]*|'') echo 'Invalid ROLLOUT_TIMEOUT_SECONDS' >&2; exit 1 ;;
esac
[ "$ROLLOUT_TIMEOUT_SECONDS" -ge 1 ] && [ "$ROLLOUT_TIMEOUT_SECONDS" -le 3600 ] || {
    echo 'Invalid ROLLOUT_TIMEOUT_SECONDS' >&2; exit 1
}

# Only existence checks: never print or copy the registry/TLS credentials.
kubectl get namespace "$TARGET_NAMESPACE" -o name >/dev/null
kubectl -n "$TARGET_NAMESPACE" get secret "$IMAGE_PULL_SECRET" -o name >/dev/null
kubectl -n "$TARGET_NAMESPACE" get secret "$TLS_SECRET_NAME" -o name >/dev/null
# Separate field managers and resource lists keep the other component unchanged.
kubectl -n "$TARGET_NAMESPACE" apply --server-side --field-manager="multica-$BUILD_COMPONENT-ci" \
    -f "$DEPLOY_DIR/manifest.json" >/dev/null

if [ "$BUILD_COMPONENT" = backend ]; then
    case "${POSTGRES_MODE:-external}" in
        builtin) kubectl -n "$TARGET_NAMESPACE" rollout status "deployment/$APP_NAME-postgres" --timeout="${ROLLOUT_TIMEOUT_SECONDS}s" ;;
        external) ;;
        *) echo 'Invalid POSTGRES_MODE' >&2; exit 1 ;;
    esac
    kubectl -n "$TARGET_NAMESPACE" rollout status "deployment/$APP_NAME-backend" --timeout="${ROLLOUT_TIMEOUT_SECONDS}s"
    kubectl -n "$TARGET_NAMESPACE" exec "deployment/$APP_NAME-backend" -c backend -- /app/server --check-config
    kubectl -n "$TARGET_NAMESPACE" exec "deployment/$APP_NAME-backend" -c backend -- \
        wget -q -O /dev/null "http://127.0.0.1:$SERVER_PORT/healthz"
else
    kubectl -n "$TARGET_NAMESPACE" rollout status "deployment/$APP_NAME-frontend" --timeout="${ROLLOUT_TIMEOUT_SECONDS}s"
    kubectl -n "$TARGET_NAMESPACE" exec "deployment/$APP_NAME-frontend" -c frontend -- node -e \
        'fetch("http://127.0.0.1:"+process.env.PORT+"/login").then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'
fi
# Failed rollout or migrations remain failures; no implicit database/application rollback.
