#!/bin/sh
set -eu
# Never trace values, Kubernetes credentials, or rendered release manifests.
set +x
: "${TARGET_NAMESPACE:?}" "${RELEASE_NAME:?}" "${FRONTEND_DOMAIN:?}" "${BACKEND_DOMAIN:?}"
: "${EXISTING_SECRET:?}" "${IMAGE_PULL_SECRET:?}" "${VALUES_FILE:?}" "${IMAGE_TAG:?}" "${IMAGE_REGISTRY:?}"

set -- "${1:?Usage: sh ci/deploy.sh package|deploy}" \
    --namespace "$TARGET_NAMESPACE" -f "$VALUES_FILE" \
    --set-string "existingSecret=$EXISTING_SECRET" \
    --set-string "imagePullSecrets[0].name=$IMAGE_PULL_SECRET" \
    --set-string "images.backend.repository=$IMAGE_REGISTRY/multica-backend" \
    --set-string "images.backend.tag=$IMAGE_TAG" \
    --set-string "images.frontend.repository=$IMAGE_REGISTRY/multica-web" \
    --set-string "images.frontend.tag=$IMAGE_TAG" \
    --set-string "ingress.frontend.host=$FRONTEND_DOMAIN" \
    --set-string "ingress.backend.host=$BACKEND_DOMAIN" \
    --set-string "backend.config.appUrl=https://$FRONTEND_DOMAIN" \
    --set-string "backend.config.frontendOrigin=https://$FRONTEND_DOMAIN" \
    --set-string "backend.config.localUploadBaseUrl=https://$BACKEND_DOMAIN" \
    --set backend.configCheck.enabled=true
mode=$1
shift
case "$mode" in
    package)
        helm lint deploy/helm/multica "$@"
        # Validate both ingress TLS and workload/storage/resource settings locally.
        helm template "$RELEASE_NAME" deploy/helm/multica "$@" >/dev/null
        mkdir -p artifacts
        helm package deploy/helm/multica --version "0.1.0-$IMAGE_TAG" --app-version "$IMAGE_TAG" --destination artifacts
        ;;
    deploy)
        [ "${DEPLOY_PRODUCTION:-false}" = true ] || { echo 'Deployment not authorized' >&2; exit 1; }
        # Existence checks only: never copy, print, or export application Secrets.
        kubectl get namespace "$TARGET_NAMESPACE" -o name >/dev/null
        kubectl -n "$TARGET_NAMESPACE" get secret "$EXISTING_SECRET" -o name >/dev/null
        kubectl -n "$TARGET_NAMESPACE" get secret "$IMAGE_PULL_SECRET" -o name >/dev/null
        # Do not use --atomic: application rollback cannot undo forward migrations.
        helm upgrade --install "$RELEASE_NAME" "artifacts/multica-0.1.0-$IMAGE_TAG.tgz" "$@" --wait --timeout 15m --history-max 10 >/dev/null
        kubectl -n "$TARGET_NAMESPACE" rollout status "deployment/$RELEASE_NAME-backend" --timeout=10m
        kubectl -n "$TARGET_NAMESPACE" rollout status "deployment/$RELEASE_NAME-frontend" --timeout=10m
        kubectl -n "$TARGET_NAMESPACE" exec "deployment/$RELEASE_NAME-backend" -c backend -- /app/server --check-config
        kubectl -n "$TARGET_NAMESPACE" exec "deployment/$RELEASE_NAME-backend" -c backend -- wget -q -O /dev/null http://127.0.0.1:8080/healthz
        kubectl -n "$TARGET_NAMESPACE" exec "deployment/$RELEASE_NAME-frontend" -c frontend -- node -e 'fetch("http://127.0.0.1:3000").then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))'
        ;;
    *) echo 'Usage: sh ci/deploy.sh package|deploy' >&2; exit 2 ;;
esac
