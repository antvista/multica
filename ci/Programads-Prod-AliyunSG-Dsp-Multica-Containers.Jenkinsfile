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
                      securityContext: {runAsUser: 0}
                      resources:
                        requests: {cpu: "2", memory: 4Gi}
                        limits: {cpu: "4", memory: 8Gi}
                    - name: node
                      image: node:22.23.4-alpine
                      command: [cat]
                      tty: true
                      securityContext: {runAsUser: 0}
                      volumeMounts:
                        - {name: native-deployment, mountPath: /run/multica-deploy}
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
                      securityContext: {runAsUser: 0}
                      volumeMounts:
                        - {name: native-deployment, mountPath: /run/multica-deploy}
                    # Test services live only inside this pod, never on production storage.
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
                      configMap: {name: docker-config}
                    - name: native-deployment
                      emptyDir: {medium: Memory}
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
        string(name: 'BRANCH_NAME', defaultValue: 'master', description: '构建分支；仓库地址和读取凭据由 Job SCM 配置')
        booleanParam(name: 'DEPLOY_PRODUCTION', defaultValue: false, description: '部署到线上；仍需管理员配置的生产审批')
        string(name: 'TARGET_NAMESPACE', defaultValue: '', description: '已存在的独立应用 namespace')
        string(name: 'FRONTEND_DOMAIN', defaultValue: '', description: '前端 HTTPS 域名，仅 hostname')
        string(name: 'BACKEND_DOMAIN', defaultValue: '', description: '后端 HTTPS 域名，仅 hostname')
        string(name: 'INGRESS_CLASS', defaultValue: '', description: 'Ingress controller class')
        string(name: 'TLS_SECRET_NAME', defaultValue: '', description: '同 namespace 内已有 TLS Secret')
        string(name: 'IMAGE_PULL_SECRET', defaultValue: '', description: '同 namespace 内已有镜像拉取 Secret')
        string(name: 'POSTGRES_HOST', defaultValue: '', description: '外部数据库地址；内置模式留空使用应用 Service')
        string(name: 'POSTGRES_PORT', defaultValue: '5432', description: 'PostgreSQL 端口')
        string(name: 'POSTGRES_DATABASE', defaultValue: 'multica', description: 'PostgreSQL 数据库名')
        string(name: 'POSTGRES_USER', defaultValue: 'multica', description: 'PostgreSQL 用户名')
        string(name: 'POSTGRES_PASSWORD_CREDENTIALS_ID', defaultValue: '', description: 'Secret text：数据库密码，不要在参数中填写密码')
        string(name: 'REDIS_URL_CREDENTIALS_ID', defaultValue: '', description: 'Secret text：完整 Redis URL，含按需认证/数据库号')
        string(name: 'JWT_SECRET_CREDENTIALS_ID', defaultValue: '', description: 'Secret text：非默认强随机 JWT secret')
        choice(name: 'AUTH_PROVIDER', choices: ['oidc', 'google'], description: '登录身份服务')
        string(name: 'AUTH_CLIENT_ID', defaultValue: '', description: 'OIDC 或 Google client ID')
        string(name: 'AUTH_CLIENT_SECRET_CREDENTIALS_ID', defaultValue: '', description: 'Secret text：登录身份服务 client secret')
        string(name: 'OIDC_ISSUER_URL', defaultValue: '', description: 'OIDC 模式的 HTTPS issuer 地址')
        string(name: 'VCS_SECRET_KEY_CREDENTIALS_ID', defaultValue: '', description: 'Secret text：32 字节 base64 VCS 加密密钥，升级不能旋转')
    }

    environment {
        BUILD_COMPONENT = 'backend'
        DEPLOY_ROOT = '/run/multica-deploy'
    }

    stages {
        stage('Checkout') {
            steps {
                container('node') {
                    sh '''
                        #!/bin/sh
                        set -eu
                        apk add --no-cache git openssh-client
                        git check-ref-format --branch "$BRANCH_NAME" >/dev/null
                        git config --global --add safe.directory "$WORKSPACE"
                        '''.stripIndent().trim()
                    script {
                        def defaults = [
                            IMAGE_REGISTRY: 'nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf',
                            IMAGE_NAME: 'multica-backend',
                            KUBE_CREDENTIALS_ID: 'novadsp-sg-k8s',
                            KUBE_API_SERVER: 'https://172.25.240.35:6443',
                            APP_NAME: 'multica',
                            SERVER_PORT: '8080',
                            VCS_ENABLED: 'true'
                        ]
                        defaults.each { key, value -> env[key] = env[key] ?: value }
                        def info = checkout([
                            $class: 'GitSCM',
                            branches: [[name: params.BRANCH_NAME]],
                            userRemoteConfigs: scm.userRemoteConfigs
                        ])
                        env.SOURCE_COMMIT = info.GIT_COMMIT
                        env.IMAGE_TAG = "${env.SOURCE_COMMIT.take(12)}-${env.BUILD_NUMBER}"
                        env.BUILD_DATE = sh(returnStdout: true, script: 'date -u +%Y-%m-%dT%H:%M:%SZ').trim()
                    }
                    sh 'node ci/release.mjs validate'
                }
            }
        }

        stage('Test and build backend') {
            steps {
                container('node') {
                    sh 'node --test ci/release.test.mjs ci/k8s.test.mjs'
                }
                container('go') {
                    sh '''
                        #!/bin/sh
                        set -eu
                        apk add --no-cache bash build-base git postgresql-client redis
                        git config --global --add safe.directory "$WORKSPACE"
                        unset APP_ENV POSTGRES_MODE POSTGRES_HOST POSTGRES_PORT POSTGRES_USER POSTGRES_DATABASE POSTGRES_PASSWORD
                        unset REDIS_URL JWT_SECRET AUTH_CLIENT_SECRET MULTICA_VCS_SECRET_KEY
                        unset OIDC_ISSUER_URL OIDC_CLIENT_ID OIDC_CLIENT_SECRET OIDC_REDIRECT_URI GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET GOOGLE_REDIRECT_URI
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
                        mkdir -p artifacts
                        (cd server && CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build \\
                            -ldflags "-s -w -X main.version=$IMAGE_TAG -X main.commit=$SOURCE_COMMIT -X main.date=$BUILD_DATE" \\
                            -o ../artifacts/multica-linux-amd64 ./cmd/multica)
                        '''.stripIndent().trim()
                }
            }
        }

        stage('Build and push backend image') {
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
                            --destination="$IMAGE_REGISTRY/$IMAGE_NAME:$IMAGE_TAG" \\
                            --digest-file="$WORKSPACE/artifacts/backend.digest"
                        '''.stripIndent().trim()
                }
            }
        }

        stage('Archive backend') {
            steps {
                container('node') { sh 'node ci/release.mjs metadata' }
                archiveArtifacts(
                    artifacts: 'artifacts/backend.digest,artifacts/multica-linux-amd64,artifacts/build-metadata.json,artifacts/SHA256SUMS',
                    fingerprint: true
                )
            }
        }

        stage('Approve backend production') {
            when { expression { params.DEPLOY_PRODUCTION } }
            steps {
                timeout(time: 20, unit: 'MINUTES') {
                    input(
                        message: "Deploy backend ${env.IMAGE_TAG} to ${env.KUBE_API_SERVER} ${params.TARGET_NAMESPACE}/${env.APP_NAME}? " +
                            'Verify trusted source, database backups and recovery readiness.',
                        ok: 'Deploy backend',
                        submitter: env.PRODUCTION_APPROVERS
                    )
                }
            }
        }

        stage('Deploy backend production') {
            when { expression { params.DEPLOY_PRODUCTION } }
            steps {
                script {
                    def bindings = [
                        string(credentialsId: params.POSTGRES_PASSWORD_CREDENTIALS_ID, variable: 'POSTGRES_PASSWORD'),
                        string(credentialsId: params.REDIS_URL_CREDENTIALS_ID, variable: 'REDIS_URL'),
                        string(credentialsId: params.JWT_SECRET_CREDENTIALS_ID, variable: 'JWT_SECRET'),
                        string(credentialsId: params.AUTH_CLIENT_SECRET_CREDENTIALS_ID, variable: 'AUTH_CLIENT_SECRET')
                    ]
                    if (env.VCS_ENABLED == 'true') {
                        bindings.add(string(credentialsId: params.VCS_SECRET_KEY_CREDENTIALS_ID, variable: 'MULTICA_VCS_SECRET_KEY'))
                    }
                    withEnv(["DEPLOY_DIR=${env.DEPLOY_ROOT}/multica-native-backend-${env.BUILD_NUMBER}"]) {
                        try {
                            withCredentials(bindings) {
                                container('node') {
                                    sh '''
                                        #!/bin/sh
                                        set -eu
                                        set +x
                                        node ci/release.mjs render
                                        '''.stripIndent().trim()
                                }
                                container('kubectl') {
                                    withKubeConfig([credentialsId: env.KUBE_CREDENTIALS_ID, serverUrl: env.KUBE_API_SERVER]) {
                                        sh 'sh ci/deploy.sh deploy'
                                    }
                                }
                            }
                        } finally {
                            container('node') { sh 'node ci/release.mjs cleanup' }
                        }
                    }
                }
            }
        }
    }
}
