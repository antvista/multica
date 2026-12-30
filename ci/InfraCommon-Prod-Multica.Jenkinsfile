pipeline {
    agent {
        kubernetes {
            cloud 'aliyun-ap-dsp'
            namespace 'ops'
            workspaceVolume persistentVolumeClaimWorkspaceVolume(
                claimName: 'jenkins-agent-workspace',
                readOnly: false
            )
            yaml '''
                apiVersion: v1
                kind: Pod
                metadata:
                  namespace: ops
                spec:
                  imagePullSecrets:
                    - name: nova-image-secret
                  containers:
                    - name: go
                      image: golang:1.27.3-alpine
                      command: [cat]
                      tty: true
                      resources:
                        requests: {cpu: "2", memory: 4Gi}
                        limits: {cpu: "4", memory: 8Gi}
                    - name: node
                      image: node:22.23.4-alpine
                      command: [cat]
                      tty: true
                      resources:
                        requests: {cpu: "2", memory: 4Gi}
                        limits: {cpu: "4", memory: 8Gi}
                    - name: kaniko
                      image: nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/public/executor:debug
                      command: [cat]
                      tty: true
                      volumeMounts:
                        - name: docker-config
                          mountPath: /kaniko/.docker/config.json
                          subPath: config.json
                          readOnly: true
                    - name: kubectl
                      image: nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/public/kubectl:1.29.3
                      command: [cat]
                      tty: true
                    # Disposable, pod-loopback-only test services; never use production data.
                    - name: test-postgres
                      image: pgvector/pgvector:pg17
                      args: ["-c", "listen_addresses=127.0.0.1"]
                      env:
                        - {name: POSTGRES_USER, value: multica_ci}
                        - {name: POSTGRES_DB, value: multica_ci}
                        - {name: POSTGRES_HOST_AUTH_METHOD, value: trust}
                    - name: test-redis
                      image: redis:7-alpine
                      args: ["redis-server", "--bind", "127.0.0.1", "--save", "", "--appendonly", "no"]
                  volumes:
                    - name: docker-config
                      configMap:
                        name: docker-config
                '''.stripIndent()
        }
    }

    options {
        skipDefaultCheckout(true)
        disableConcurrentBuilds()
        timeout(time: 120, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '30', artifactNumToKeepStr: '30'))
    }

    parameters {
        booleanParam(
            name: 'DEPLOY_PRODUCTION',
            defaultValue: false,
            description: 'Push/package only unless explicitly enabled; deployment also requires approval'
        )
        string(
            name: 'TARGET_NAMESPACE',
            defaultValue: '',
            description: 'Required existing Multica namespace (not ops/default)'
        )
        string(
            name: 'RELEASE_NAME',
            defaultValue: '',
            description: 'Required independent Multica Helm release'
        )
        string(
            name: 'FRONTEND_DOMAIN',
            defaultValue: '',
            description: 'Required HTTPS frontend hostname'
        )
        string(
            name: 'BACKEND_DOMAIN',
            defaultValue: '',
            description: 'Required HTTPS API hostname'
        )
        string(
            name: 'EXISTING_SECRET',
            defaultValue: '',
            description: 'Required pre-created application Secret name in target namespace'
        )
        string(
            name: 'IMAGE_PULL_SECRET',
            defaultValue: '',
            description: 'Required pre-created image pull Secret name in target namespace'
        )
        string(
            name: 'VALUES_FILE',
            defaultValue: '',
            description: 'Required repository-relative non-secret production values YAML'
        )
        // PRODUCTION_APPROVERS is an administrator-owned job environment setting, not a build parameter.
    }

    environment {
        IMAGE_REGISTRY = 'nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf'
        HELM_VERSION = 'v3.17.3'
    }

    stages {
        stage('Checkout and validate inputs') {
            steps {
                // Repository URL, branch and credentials come from the Jenkins job SCM.
                script {
                    deleteDir()
                    def checkoutInfo = checkout scm
                    env.SOURCE_COMMIT = checkoutInfo.GIT_COMMIT
                }
                container('node') {
                    script {
                        env.IMAGE_TAG = "${env.SOURCE_COMMIT.take(12)}-${env.BUILD_NUMBER}"
                        env.BUILD_DATE = sh(
                            returnStdout: true,
                            script: 'date -u +%Y-%m-%dT%H:%M:%SZ'
                        ).trim()
                        sh 'node ci/release.mjs validate'
                    }
                }
            }
        }

        stage('Test and build') {
            parallel {
                stage('Backend and CLI') {
                    steps {
                        container('go') {
                            sh '''
                                #!/bin/sh
                                set -eu
                                apk add --no-cache bash build-base git postgresql-client redis curl ca-certificates
                                git config --global --add safe.directory "$WORKSPACE"
                                export DATABASE_URL='postgres://multica_ci@127.0.0.1:5432/multica_ci?sslmode=disable'
                                export REDIS_TEST_URL='redis://127.0.0.1:6379/1'
                                export GOFLAGS='-count=1'
                                for attempt in $(seq 1 60); do
                                    if pg_isready -h 127.0.0.1 -U multica_ci -d multica_ci; then break; fi
                                    if [ "$attempt" = 60 ]; then exit 1; fi
                                    sleep 2
                                done
                                for attempt in $(seq 1 60); do
                                    if [ "$(redis-cli -h 127.0.0.1 ping)" = PONG ]; then break; fi
                                    if [ "$attempt" = 60 ]; then exit 1; fi
                                    sleep 2
                                done
                                (cd server && go vet -race -tags agentintegration ./... && go run ./cmd/migrate up)
                                bash scripts/test-go.sh --race
                                mkdir -p artifacts .ci-tools
                                (cd server && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build \\
                                    -ldflags "-s -w -X main.version=$IMAGE_TAG -X main.commit=$SOURCE_COMMIT -X main.date=$BUILD_DATE" \\
                                    -o ../artifacts/multica-linux-amd64 ./cmd/multica)
                                case "$(uname -m)" in x86_64) arch=amd64;; aarch64) arch=arm64;; *) exit 1;; esac
                                archive="helm-$HELM_VERSION-linux-$arch.tar.gz"
                                curl -fsSL "https://get.helm.sh/$archive" -o ".ci-tools/$archive"
                                curl -fsSL "https://get.helm.sh/$archive.sha256sum" -o ".ci-tools/$archive.sha256sum"
                                (cd .ci-tools && sha256sum -c "$archive.sha256sum" && tar -xzf "$archive" && cp "linux-$arch/helm" helm)
                                export PATH="$WORKSPACE/.ci-tools:$PATH"
                                bash scripts/helm-config.test.sh
                                '''.stripIndent().trim()
                        }
                    }
                }

                stage('Web') {
                    steps {
                        container('node') {
                            sh '''
                                #!/bin/sh
                                set -eu
                                apk add --no-cache git python3 make g++
                                corepack enable
                                corepack prepare "$(node -p 'require("./package.json").packageManager')" --activate
                                pnpm install --frozen-lockfile
                                node --test ci/release.test.mjs
                                pnpm exec turbo typecheck lint test --filter='@multica/web...'
                                STANDALONE=true NEXT_PUBLIC_APP_VERSION="$IMAGE_TAG" pnpm --filter @multica/web build
                                '''.stripIndent().trim()
                        }
                    }
                }
            }
        }

        stage('Build and push images') {
            steps {
                container('kaniko') {
                    sh '''
                        #!/busybox/sh
                        set -eu
                        /kaniko/executor \\
                            --cache=false \\
                            --context="$WORKSPACE" \\
                            --dockerfile="$WORKSPACE/Dockerfile" \\
                            --build-arg="VERSION=$IMAGE_TAG" \\
                            --build-arg="COMMIT=$SOURCE_COMMIT" \\
                            --build-arg="DATE=$BUILD_DATE" \\
                            --destination="$IMAGE_REGISTRY/multica-backend:$IMAGE_TAG" \\
                            --digest-file="$WORKSPACE/artifacts/backend.digest"
                        /kaniko/executor \\
                            --cache=false \\
                            --context="$WORKSPACE" \\
                            --dockerfile="$WORKSPACE/Dockerfile.web" \\
                            --build-arg="NEXT_PUBLIC_APP_VERSION=$IMAGE_TAG" \\
                            --destination="$IMAGE_REGISTRY/multica-web:$IMAGE_TAG" \\
                            --digest-file="$WORKSPACE/artifacts/frontend.digest"
                        '''.stripIndent().trim()
                }
            }
        }

        stage('Archive release') {
            steps {
                container('kubectl') {
                    sh '''
                        #!/bin/sh
                        set -eu
                        export PATH="$WORKSPACE/.ci-tools:$PATH"
                        sh ci/deploy.sh package
                        '''.stripIndent().trim()
                }
                container('node') {
                    sh 'node ci/release.mjs metadata'
                }
                archiveArtifacts(
                    artifacts: 'artifacts/*.tgz,artifacts/multica-linux-amd64,' +
                        'artifacts/*.digest,artifacts/build-metadata.json,artifacts/SHA256SUMS',
                    fingerprint: true
                )
            }
        }

        stage('Approve production') {
            when {
                expression { params.DEPLOY_PRODUCTION }
            }
            steps {
                timeout(time: 20, unit: 'MINUTES') {
                    input(
                        message: "Deploy Multica ${env.IMAGE_TAG} to ${params.TARGET_NAMESPACE}/${params.RELEASE_NAME}? " +
                            'Migrations are forward-only; verify backup/recovery readiness.',
                        ok: 'Deploy',
                        submitter: env.PRODUCTION_APPROVERS
                    )
                }
            }
        }

        stage('Deploy production') {
            when {
                expression { params.DEPLOY_PRODUCTION }
            }
            steps {
                container('kubectl') {
                    withKubeConfig([
                        credentialsId: 'novadsp-sg-k8s',
                        serverUrl: 'https://172.25.240.35:6443'
                    ]) {
                        sh '''
                            #!/bin/sh
                            set -eu
                            export PATH="$WORKSPACE/.ci-tools:$PATH"
                            sh ci/deploy.sh deploy
                            '''.stripIndent().trim()
                    }
                }
            }
        }
    }
}
