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
        string(name: 'TARGET_NAMESPACE', defaultValue: '', description: '已存在的独立应用 namespace')
        string(name: 'FRONTEND_DOMAIN', defaultValue: '', description: '前端 HTTPS 域名，仅 hostname')
        string(name: 'INGRESS_CLASS', defaultValue: '', description: 'Ingress controller class')
        string(name: 'TLS_SECRET_NAME', defaultValue: '', description: '同 namespace 内已有 TLS Secret')
        string(name: 'IMAGE_PULL_SECRET', defaultValue: '', description: '同 namespace 内已有镜像拉取 Secret')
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
                        def defaults = [
                            IMAGE_REGISTRY: 'nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf',
                            IMAGE_NAME: 'multica-web',
                            KUBE_CREDENTIALS_ID: 'novadsp-sg-k8s',
                            KUBE_API_SERVER: 'https://172.25.240.35:6443',
                            APP_NAME: 'multica',
                            SERVER_PORT: '3000'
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
                        message: "Deploy frontend ${env.IMAGE_TAG} to ${env.KUBE_API_SERVER} ${params.TARGET_NAMESPACE}/${env.APP_NAME}?",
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
                                withKubeConfig([credentialsId: env.KUBE_CREDENTIALS_ID, serverUrl: env.KUBE_API_SERVER]) {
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
