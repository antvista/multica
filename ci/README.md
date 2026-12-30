# Jenkins 打包与生产发布

入口：`ci/InfraCommon-Prod-Multica.Jenkinsfile`。默认仅测试、构建、推送镜像并归档；不会连接生产集群。只有 `DEPLOY_PRODUCTION=true` 且受控审批通过，才运行生产部署。

## 必须由 Jenkins 管理员配置

- 使用 Pipeline from SCM：在 Jenkins job 中配置实际仓库 URL、分支和具有读取权限的 SCM credentials，脚本路径为 `ci/InfraCommon-Prod-Multica.Jenkinsfile`。流水线使用 `checkout scm`，不写死 GitHub/GitLab 地址；后续迁移到 GitLab 时，更新 job 的仓库地址、分支与对应凭据，并保证新仓库包含此 Jenkinsfile。SSH 使用有仓库读取权限的 SSH 凭据，HTTPS 使用相应访问凭据，不假设旧凭据可访问新仓库。只允许运行受信任的版本化流水线，不向不受信任 PR 开放生产凭据。
- 插件：Pipeline、Git、Kubernetes、Kubernetes CLI（`withKubeConfig`）。限制 job 配置、构建、Replay、审批及凭据使用权限；有配置/Replay 权限者能改变流水线，这不是代码可替代的权限边界。
- 复用已批准的 Kubernetes cloud `aliyun-ap-dsp`、agent namespace `ops`、workspace PVC `jenkins-agent-workspace`、agent image pull Secret `nova-image-secret`、只读挂载的 `docker-config` ConfigMap。
- Kaniko 使用参考镜像 `nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/public/executor:debug`，目标 registry 为 `nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf`。管理员必须确认 ConfigMap 提供该仓库推送权限；流水线不读取或输出其内容。
- 发布 credential `novadsp-sg-k8s`，server `https://172.25.240.35:6443`；管理员须配置真实授权、TLS 信任及必要的 namespace/Helm/Deployment/Secret 元数据/exec 权限。代码不会绕过证书校验、创建 namespace 或提升 RBAC。核对参考 kubectl `1.29.3` 与集群版本兼容性。
- **生产审批名单 `PRODUCTION_APPROVERS` 必须作为管理员拥有的 job 环境变量设置**，逗号分隔 Jenkins 用户/组 ID；不能开放为用户可自由指定的构建参数。生产请求缺少名单时提前失败。Jenkins 管理员仍具有 Jenkins 自身的审批特权。
- agent 可访问固定 Go/Node、pgvector、Redis 镜像及 npm/Go/Alpine 依赖源、`get.helm.sh`；Go/Node 版本与 Dockerfiles 一致，pnpm 从 `package.json` 读取（当前 `10.28.2`）。Helm 固定 `v3.17.3`，下载后验证官方 SHA-256。没有臆造私有 Go/Node/Helm 镜像。

## 每次构建必须明确输入

| 参数 | 含义 |
| --- | --- |
| `TARGET_NAMESPACE` | 已建立的 Multica 独立 namespace；拒绝 `ops`/`default`/Kubernetes 系统 namespace |
| `RELEASE_NAME` | Multica 独立 Helm release 名称 |
| `FRONTEND_DOMAIN` / `BACKEND_DOMAIN` | 不同的前端/API HTTPS 域名，仅 hostname，无 scheme/path |
| `EXISTING_SECRET` | 目标 namespace 内已存在的应用 Secret 名称 |
| `IMAGE_PULL_SECRET` | 目标 namespace 内已存在的 registry pull Secret 名称；不是默认从 `ops` 复制 |
| `VALUES_FILE` | checkout 内非敏感生产 values YAML 的相对路径；必须事先由运维配置，不提供猜测的生产文件 |
| `DEPLOY_PRODUCTION` | 默认 `false`；`true` 也不替代审批或真实权限 |

`VALUES_FILE` 必须明确审阅容量/副本数、资源、内外部 PostgreSQL、数据库/上传持久卷及 StorageClass、ingress controller/TLS Secret、认证与注册策略、Redis、OIDC、CORS、上传/S3 等真实设置。流水线覆盖双镜像 repository/tag、域名、HTTPS 应用 URL、Secret 引用并启用 `backend.configCheck.enabled`；其余设置完全来自 values/chart，不捕获线上副本数后盲目回退成 1，不使用 `--reuse-values`。TLS ingress 必须启用并配置已存在的 TLS Secret 和两个输入域名的 hosts。不得将真实密码、token、私钥或带认证信息的数据库/Redis URL 放入 values。

应用 Secret 由运维**事先独立创建**，本流水线不创建、复制、导出或归档 Secret。通过 `envFrom` 提供 `JWT_SECRET`、`OIDC_CLIENT_SECRET`（或使用 Google 时的 `GOOGLE_CLIENT_SECRET`）、内置数据库的 `POSTGRES_PASSWORD` 或外置数据库的 `DATABASE_URL`；认证 Redis 的 `REDIS_URL` 也放在此 Secret。VCS 启用时还须提供既有有效的 `MULTICA_VCS_SECRET_KEY`，不得自动旋转。其他非敏感环境配置由 Helm ConfigMap 提供：

- `backend.config.oidcIssuerUrl` / `oidcClientId` / `oidcRedirectUri` 对应 `OIDC_ISSUER_URL` / `OIDC_CLIENT_ID` / `OIDC_REDIRECT_URI`；回调地址必须与实际路由及身份提供商注册匹配。
- `backend.config.redisUrl` / `redisClusterMode` 对应 `REDIS_URL` / `REDIS_CLUSTER_MODE`；Secret 的 envFrom 在 ConfigMap 后，Secret 值优先。
- `backend.config.allowSignup=false` 或明确受控 allowlist；不设置固定验证码，不把邮件配置作为当前登录的发布前置条件。

## 产物、部署与失败行为

1. checkout 的真实完整 commit 与 Jenkins build number 构成唯一 tag `<commit前12位>-<build number>`，不推送 `latest`。Go/CLI 和 Web 测试、typecheck/lint/build 任一失败均阻止推送。
2. Go DB 测试使用当前 agent pod 内的临时 PostgreSQL/Redis，二者仅绑定 loopback，无生产数据库 URL、Service 或持久数据库卷；绝不对生产库执行测试迁移。生产 API 镜像继续复用原 Dockerfile/entrypoint 的有锁 `migrate up`。
3. Kaniko 分别构建 backend/web 并输出 registry image digest。归档版本化 Helm tgz、Linux amd64 CLI、双镜像 digest、白名单 `build-metadata.json`、`SHA256SUMS`。不归档 values、渲染 manifests、环境变量或 kubeconfig。metadata 仅记录**部署意图**，不是部署成功证明。
4. 审批提示必须先确认备份与恢复准备。发布检查 namespace/两个 Secret 的存在，执行 `helm upgrade --install --wait`，检查两个 Deployment rollout、后端 `server --check-config` 和 `/healthz`、前端内部 HTTP 健康。
5. 生产 backend 的 initContainer 在正常 entrypoint/迁移前运行静态 `server --check-config`，保留 JWT、受控注册、Google/OIDC 和 Redis 配置检查。检查不连接 Redis/OIDC，不能证明实际登录或限流；运维须另行验证外网 TLS/Ingress、OIDC 登录/回调、Redis 可用性与有效限流、Agent/Daemon 隔离。
6. 任何部署、rollout、配置或健康检查失败都会使 job 失败。没有 `--atomic`、自动 rollback、数据库重置或 migration down：Helm/app 回滚不能撤销向前数据库迁移，失败需人工检查和授权恢复。

## 本地无生产连接验证

```sh
node --test ci/release.test.mjs
sh -n ci/deploy.sh
bash scripts/helm-config.test.sh
```

前两项使用本地 fake 命令/静态断言，最后一项需要 Helm，检查 chart lint/render、imagePullSecrets、OIDC/Redis、配置检查 initContainer 和缺失 TLS 的拒绝行为。它们不能替代 Jenkins 插件环境的 Declarative linter、实际镜像构建/推送或经授权的生产发布验收。
