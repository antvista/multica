# Jenkins 原生 Kubernetes 打包发布

本目录使用两个独立 Jenkins Job，不安装、下载或调用 Helm，不读取生产 values 文件。

| Job | Jenkins 脚本路径 | Dockerfile | 发布范围 |
| --- | --- | --- | --- |
| 后端 | `ci/Programads-Prod-AliyunSG-Dsp-Multica-Containers.Jenkinsfile` | `Dockerfile` | API、配置、上传 PVC；显式内置模式时还包括 PostgreSQL |
| 前端 | `ci/Programads-Prod-AliyunSG-Dsp-Multica-Frontend-Containers.Jenkinsfile` | `Dockerfile.web` | 前端配置、Deployment、Service、Ingress；不修改后端、数据库和应用 Secret |

默认 `DEPLOY_PRODUCTION=false`，只运行测试、构建镜像、推送和归档。设为 `true` 后，必须通过管理员配置的生产分支策略和人工审批，才连接生产集群。未执行实际 Jenkins/Kaniko/K8s 发布前，不应把本地测试称为线上验收。

## Jenkins 管理员准备

- 两个 Job 均使用 Pipeline from SCM。仓库地址和读取 credentials 由 Job 管理，不写死 GitHub/GitLab；`BRANCH_NAME` 选择构建分支。迁到 GitLab 时更新两个 Job 的 SCM 地址和读取凭据，并将 Jenkinsfile 及本目录辅助脚本提交到对应分支。
- 只允许受信任代码和操作人员使用 Job。限制配置、构建参数、Replay、Workspace/PVC 读取和凭据权限；不要把生产或镜像推送权限开放给不受信任的 PR/分支。
- 需要 Pipeline、Git、Kubernetes、Credentials Binding 和 Kubernetes CLI（`withKubeConfig`）插件。
- 按参考复用 cloud `aliyun-ap-dsp`、Agent namespace `ops`、workspace PVC `jenkins-agent-workspace` 和拉取 Secret `nova-image-secret`。Go/Node 编译容器版本与仓库 Dockerfile 一致。Agent 需要访问其镜像与 Go/npm/Alpine 软件源。
- Kaniko 按参考使用私有 `public/executor:debug`，只读挂载 `docker-config` ConfigMap 的 Docker 推送配置。`IMAGE_REGISTRY` 默认沿用参考仓库；特殊环境由管理员配置 Job 环境变量覆盖，并确认推送配置对该目标有效，不打印配置内容。
- `KUBE_CREDENTIALS_ID`、`KUBE_API_SERVER` 默认沿用参考集群，不再出现在构建表单中；特殊环境由管理员配置 Job 环境变量覆盖。凭据必须具有目标 namespace 中所需资源、Secret 元数据、apply、rollout 和 exec 权限；不跳过 TLS 检查、不创建 namespace、不自动提升 RBAC。
- `PRODUCTION_APPROVERS` 和 `PRODUCTION_BRANCHES` 是管理员拥有的 Job 环境变量，不能开放成普通构建参数。前者为逗号分隔 Jenkins 用户/组 ID，后者为逗号分隔的明确分支名称；不支持通配符。生产构建缺失或不匹配时提前失败。
- 如需后端生产部署，事先创建下表中的 **Secret text** 类型 Jenkins Credentials，并授权给该 Job。不要把真实密码、Token、client secret 填进普通参数或仓库。

## 构建表单：核心参数

前端仅保留以下 7 项；后端共 20 项，额外保留数据库和身份服务连接信息。仅打包只需选择分支，部署开关默认关闭；打开后才要求部署相关信息。

| 公共参数 | 作用 |
| --- | --- |
| `BRANCH_NAME` | 构建分支，默认 `master`；SCM 读取权限由管理员配置 |
| `DEPLOY_PRODUCTION` | 默认 `false`；开启不等于已获生产权限 |
| `TARGET_NAMESPACE` | 已存在的应用 namespace；拒绝 `ops`、`default` 和 `kube-*` |
| `FRONTEND_DOMAIN` | 前端 HTTPS hostname，无 scheme/path |
| `INGRESS_CLASS` | 已安装 Ingress controller 的 class |
| `TLS_SECRET_NAME` | 同 namespace 中已存在的 TLS Secret；证书覆盖当前端域名 |
| `IMAGE_PULL_SECRET` | 同 namespace 中已存在的镜像拉取 Secret，不从 `ops` 复制 |

| 后端额外参数 | 作用 |
| --- | --- |
| `BACKEND_DOMAIN` | 后端 HTTPS hostname，须与前端不同 |
| `POSTGRES_HOST` | 外部数据库 DNS/IP；内置模式留空使用应用 Service |
| `POSTGRES_PORT` | 数据库端口，默认 5432 |
| `POSTGRES_DATABASE` / `POSTGRES_USER` | 库名与用户，默认 `multica`；已有数据库保持原值 |
| `POSTGRES_PASSWORD_CREDENTIALS_ID` | Secret text：数据库密码，URI 自动编码 |
| `REDIS_URL_CREDENTIALS_ID` | Secret text：完整 Redis URL，包含认证、端口和数据库号 |
| `JWT_SECRET_CREDENTIALS_ID` | Secret text：非默认强随机 JWT 密钥 |
| `AUTH_PROVIDER` / `AUTH_CLIENT_ID` | `oidc`（默认）或 `google`，及对应 client ID |
| `AUTH_CLIENT_SECRET_CREDENTIALS_ID` | Secret text：身份服务 client secret |
| `OIDC_ISSUER_URL` | OIDC HTTPS issuer；Google 模式不需要 |
| `VCS_SECRET_KEY_CREDENTIALS_ID` | Secret text：现有 32-byte base64 VCS 加密密钥；关闭 VCS 时不需要 |

## 默认值与高级配置

以下选项不出现在构建表单中，不需要每次填写。需要特殊配置时，由管理员以同名 **Job 环境变量**设置；已配置的非空值优先于默认值，`false`、`0` 等显式值不会被覆盖。高级项仍执行原有参数校验。Job 环境变量仅配置非敏感选项，密码和密钥仍通过 Credentials 绑定，不要明文填写。

| 配置 | 默认值 |
| --- | --- |
| `IMAGE_REGISTRY` | `nova-image-service-registry-vpc.ap-southeast-1.cr.aliyuncs.com/nova-inf` |
| `IMAGE_NAME` | 后端 `multica-backend`；前端 `multica-web` |
| `KUBE_CREDENTIALS_ID` / `KUBE_API_SERVER` | `novadsp-sg-k8s` / `https://172.25.240.35:6443` |
| `APP_NAME` | `multica`；两个 Job 必须保持一致 |
| `SERVER_PORT` / `REPLICAS` | 后端 8080、前端 3000；副本数 1 |
| `CPU_REQUEST` / `CPU_LIMIT` | `100m` / `1000m` |
| `MEMORY_REQUEST` / `MEMORY_LIMIT` | `256Mi` / `1Gi` |
| `ROLLOUT_TIMEOUT_SECONDS` | 600；范围 1–3600，同步设置 Deployment progress deadline |
| `POSTGRES_MODE` / `POSTGRES_SSLMODE` | `external` / `require`；显式 `builtin` 模式使用 `disable` |
| `DATABASE_STARTUP_TIMEOUT_SECONDS` / `DATABASE_CONNECT_TIMEOUT_SECONDS` | 180 / 5；启动范围 0–3600，0 表示立即失败；连接范围 1–3600 |
| `POSTGRES_IMAGE` / `POSTGRES_STORAGE_SIZE` / `POSTGRES_STORAGE_CLASS` | 内置模式：`pgvector/pgvector:pg17` / `10Gi` / 集群默认 class |
| `REDIS_CLUSTER_MODE` | `false`；开启 cluster 时使用数据库 0，可配置多个 seed |
| `AUTH_REDIRECT_URI` | `https://<FRONTEND_DOMAIN>/auth/callback` |
| `ALLOW_SIGNUP` / `ALLOWED_EMAILS` / `ALLOWED_EMAIL_DOMAINS` | `false` / 空 / 空；开启注册必须配置受控名单 |
| `VCS_ENABLED` | `true`；设为 `false` 时不绑定 VCS 密钥 |
| `UPLOADS_PVC_NAME` / `UPLOADS_SIZE` / `UPLOADS_STORAGE_CLASS` | `<APP_NAME>-backend-uploads` / `5Gi` / 集群默认 class |
| `UPLOADS_ACCESS_MODE` | `ReadWriteOnce`；后端多副本必须显式设置 `ReadWriteMany` |
| `EXTRA_CA_CONFIGMAP` | 空；可配置已有 CA ConfigMap，保持系统 CA 信任 |
| `API_BASE_URL` | 前端代理默认 `http://<APP_NAME>-backend:8080` |

升级已有部署时，先把原表单中的非默认高级项迁入 Job 环境变量，特别是 `APP_NAME`、数据库模式、存储和注册策略，避免改变现有资源或数据库目标。后端自定义端口或位于不同 namespace/集群时，前端 Job 设置 `API_BASE_URL` 为实际地址；前端不需要数据库、Redis、JWT 或身份服务 secret。

外部模式只连接已存在的 PostgreSQL，不创建或删除外部业务数据库。内置模式明确创建 PostgreSQL Deployment、内部 Service 和数据 PVC，只有一个副本，不是 HA。首次新库登录须配置受控邮箱/域名名单或有效邀请，使预期身份可通过准入；邮箱只是身份资料，不再提供验证码登录。

已有数据库升级时保留原用户名、库名、密码和 VCS 加密密钥。仅修改 Secret 不会自动修改 PostgreSQL 角色密码；改模式也不会迁移数据。变更 PG 主版本、数据库目标、StorageClass/PVC 之前，必须独立完成备份、迁移/恢复验证及授权。本流水线不执行 `DROP`、reset、migration down、PVC 删除或隐式 rollback；切到外部模式不会自动删除原内置 PG/PVC。

## 发布和归档

1. 每个 Job 从实际 checkout commit 和 build number 生成 `<commit前12位>-<build number>` 镜像标签；不使用 `latest`。
2. 测试或构建失败阻止镜像推送。后端 DB/Redis 测试只连接 Agent pod 中的 loopback 临时服务，生产连接参数和密钥不参与测试。
3. 分别归档当前端 digest、白名单 `build-metadata.json` 和 `SHA256SUMS`；后端另归档 Linux amd64 CLI。metadata 记录构建与部署意图，不代表发布成功；不归档环境、values、Kubeconfig 或敏感资源清单，也不收集另一端旧产物。
4. 生产审批后才绑定真实 Jenkins Credentials。Node 生成原生 K8s JSON List，`kubectl` 可直接应用 JSON，无 Helm/yq/YAML 模板工具依赖。
5. 敏感清单位于只挂载给 Node/Kubectl 的内存 `emptyDir`，目录 0700、文件 0600，不在 checkout 或共享 workspace PVC；`finally` 仅清理本次清单。Agent 被强制终止时临时卷随 Pod 生命周期销毁。Kubeconfig 的管理与清理由 Jenkins 插件负责。
6. `kubectl apply --server-side` 使用当前端独立 field manager，不用 `--force-conflicts` 或 `--prune`。前端仅更新自身四种资源；后端不生成前端资源，因此不会覆盖另一端镜像。
7. 后端 initContainer 先执行静态 `server --check-config`，再由既有 entrypoint 运行有锁的 `migrate up`。这不证明 Redis、真实 SSO、有效限流或 Agent 隔离；运维仍需验证。
8. 等待当前端 Deployment rollout；内置 PG 还等待数据库 Deployment。前端通过 `/login` startup/readiness/liveness 探针确认每个副本可服务，后端通过健康探针确认就绪。`ROLLOUT_TIMEOUT_SECONDS` 同步设置 Deployment progress deadline；增大数据库启动预算时，后端 startup probe 自动延长，仍需为 rollout 预留镜像拉取、迁移和启动时间。配置、迁移、apply、rollout 或健康失败都让 Job 失败，不吞错或自动回滚数据库。生产执行前确认备份和恢复准备。

旧 Helm 安装方式可供其他场景使用，但不要在同一资源上交替运行旧 Helm upgrade 与新原生 Job。现有资源的 ownership、selector、存储迁移需要运维独立确认；本流水线不自动夺取字段、重建 Deployment 或删除旧资源。

## 本地验证

```sh
node --test ci/release.test.mjs ci/k8s.test.mjs
sh -n ci/deploy.sh
```

测试使用 fake 命令、假凭据和本地临时目录，验证参数、资源范围、密码编码、清单权限/清理、失败及分端发布。还可用 Groovy compiler 检查两个 Jenkinsfile，但这不替代 Jenkins 插件 Declarative linter、真实镜像构建/推送或授权线上发布验收。
