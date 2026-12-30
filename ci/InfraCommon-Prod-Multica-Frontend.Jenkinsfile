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
                    - name: node
                      image: node:22.23.4-alpine
                      command: [cat]
                      tty: true
                      securityContext: {runAsUser: 0}
                      resources:
                        requests: {cpu: "2", memory: 4Gi}
                        limits: {cpu: "4", memory: 8Gi}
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
        booleanParam(name: 'DEPLOY_PRODUCTION', defaultValue: false, description: '部署前端到线上；仍需管理员配置的审批')
        string(name: 'IMAGE_REGISTRY', defaultValue: 'nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf', description: '镜像仓库及项目路径')
        string(name: 'IMAGE_NAME', defaultValue: 'multica-web', description: '前端镜像名称')
        string(name: 'KUBE_CREDENTIALS_ID', defaultValue: 'novadsp-sg-k8s', description: 'Jenkins 集群凭据 ID')
        string(name: 'KUBE_API_SERVER', defaultValue: 'https://172.25.240.35:6443', description: '目标集群 API 地址')
        string(name: 'TARGET_NAMESPACE', defaultValue: '', description: '已存在的独立应用 namespace')
        string(name: 'APP_NAME', defaultValue: '', description: '应用名称；与后端 Job 使用同一个值')
        string(name: 'FRONTEND_DOMAIN', defaultValue: '', description: '前端 HTTPS 域名，仅 hostname')
        string(name: 'API_BASE_URL', defaultValue: '', description: 'API 代理地址；空值使用应用后端内部 Service 的 8080 端口')
        string(name: 'INGRESS_CLASS', defaultValue: '', description: 'Ingress controller class')
        string(name: 'TLS_SECRET_NAME', defaultValue: '', description: '同 namespace 内已有 TLS Secret')
        string(name: 'IMAGE_PULL_SECRET', defaultValue: '', description: '同 namespace 内已有镜像拉取 Secret')
        string(name: 'SERVER_PORT', defaultValue: '3000', description: '前端服务端口')
        string(name: 'REPLICAS', defaultValue: '1', description: '前端副本数')
        string(name: 'ROLLOUT_TIMEOUT_SECONDS', defaultValue: '600', description: 'Deployment 发布等待秒数，1–3600')
        string(name: 'CPU_REQUEST', defaultValue: '100m', description: '前端 CPU request')
        string(name: 'CPU_LIMIT', defaultValue: '1000m', description: '前端 CPU limit')
        string(name: 'MEMORY_REQUEST', defaultValue: '256Mi', description: '前端 memory request')
        string(name: 'MEMORY_LIMIT', defaultValue: '1Gi', description: '前端 memory limit')
    }

    environment {
        BUILD_COMPONENT = 'frontend'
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

        stage('Test and build frontend') {
            steps {
                container('node') {
                    sh '''
                        #!/bin/sh
                        set -eu
                        apk add --no-cache git python3 make g++
                        corepack enable
                        corepack prepare "$(node -p 'require("./package.json").packageManager')" --activate
                        pnpm install --frozen-lockfile
                        node --test ci/release.test.mjs ci/k8s.test.mjs
                        pnpm exec turbo typecheck lint test --filter='@multica/web...'
                        STANDALONE=true NEXT_PUBLIC_APP_VERSION="$IMAGE_TAG" \\
                            NEXT_DIST_DIR=".next/ci-frontend-$BUILD_NUMBER" pnpm --filter @multica/web build
                        mkdir -p artifacts
                        '''.stripIndent().trim()
                }
            }
        }

        stage('Build and push frontend image') {
            steps {
                container('kaniko') {
                    sh '''
                        #!/busybox/sh
                        set -eu
                        /kaniko/executor \\
                            --cache=false \\
                            --context="$WORKSPACE" \\
                            --dockerfile="$WORKSPACE/Dockerfile.web" \\
                            --build-arg="NEXT_PUBLIC_APP_VERSION=$IMAGE_TAG" \\
                            --destination="$IMAGE_REGISTRY/$IMAGE_NAME:$IMAGE_TAG" \\
                            --digest-file="$WORKSPACE/artifacts/frontend.digest"
                        '''.stripIndent().trim()
                }
            }
        }

        stage('Archive frontend') {
            steps {
                container('node') { sh 'node ci/release.mjs metadata' }
                archiveArtifacts(
                    artifacts: 'artifacts/frontend.digest,artifacts/build-metadata.json,artifacts/SHA256SUMS',
                    fingerprint: true
                )
            }
        }

        stage('Approve frontend production') {
            when { expression { params.DEPLOY_PRODUCTION } }
            steps {
                timeout(time: 20, unit: 'MINUTES') {
                    input(
                        message: "Deploy frontend ${env.IMAGE_TAG} to ${params.KUBE_API_SERVER} ${params.TARGET_NAMESPACE}/${params.APP_NAME}?",
                        ok: 'Deploy frontend',
                        submitter: env.PRODUCTION_APPROVERS
                    )
                }
            }
        }

        stage('Deploy frontend production') {
            when { expression { params.DEPLOY_PRODUCTION } }
            steps {
                script {
                    withEnv(["DEPLOY_DIR=${env.DEPLOY_ROOT}/multica-native-frontend-${env.BUILD_NUMBER}"]) {
                        try {
                            container('node') {
                                sh 'node ci/release.mjs render'
                            }
                            container('kubectl') {
                                withKubeConfig([credentialsId: params.KUBE_CREDENTIALS_ID, serverUrl: params.KUBE_API_SERVER]) {
                                    sh 'sh ci/deploy.sh deploy'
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
