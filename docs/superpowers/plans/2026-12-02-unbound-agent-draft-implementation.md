---
task_id: multica-unbound-agent-draft-20261202
stage: implementation-plan
author: 主协调员
date: 2026-12-02
updated_at: 2026-12-07
status: scoped-desktop-accepted-release-pending
run_mode: manual
---

# 未绑定运行时 Agent 草案 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `subagent-driven-development` or `executing-plans` to implement this plan task-by-task. Steps use checkbox syntax. Task 1–5代码及Task 6获准基础Web/桌面验收已完成，下方执行状态主表保留完整历史证据，不重复实施未勾选的历史示例。2026-12-21 用户已确认[需求辅助建设团队设计](../specs/2026-12-21-assisted-team-construction-design.md)，后续建议与原子建设从 `e9514a379` 派生并已完成代码验证。不能重建已有项目或修改Mika；数据库测试、服务切换、实际试点资源和模型操作仍独立授权。代码合并不等于全部真实业务或模型验收完成。

**Goal:** 用户可以显式保存无运行时的普通 Agent 配置，服务端禁止其实际执行；不创建假执行器或改变历史恢复合同。

**Architecture:** 复用 `agent.runtime_id=NULL` 和既有未绑定响应。后端新增纯请求验证与显式创建分支，补足相关执行拒绝；Core 增加互斥请求及有限创建响应解析；Web/Desktop 在共享手工流程中提供草案模式，隔离本地存储槽。没有数据库迁移或新路由。

**Tech Stack:** Go、现有 pgx/sqlc/PostgreSQL、TypeScript、Zod、React、TanStack Query、Zustand、Vitest、Playwright。

**Spec:** [未绑定运行时的 Agent 草案：最小设计](../specs/2026-12-02-unbound-agent-draft-design.md)，规格提交 `0c585accd`。与计划冲突时以规格为准，记录裁决，不私自扩大范围。

---

## 执行状态主表（2026-12-07）

**12/07 当前增量：**用户已独立批准实际验收模式Electron、新API/Web、唯一测试身份/工作区与独立存储根写入清理。固定源码 `c9ee052a8` 重新构建并核验进程/库归属后，桌面草案入口、标签切走/切回恢复、正常私有offline保存/真实GET、HTTP模拟失败保留输入的单场景1/1通过（6.3秒，0skip/自动重试）。最终专用库10表0、Electron已退出、新API/Web已停、独立根精确删除，现有desktop配置摘要与原服务保持。未创建runtime/任务或启动CLI/Daemon/模型；这只是当前机器的隔离桌面验收，不放行业务部署、全平台或117个未覆盖Go条件。

**12/04 门禁增量：**用户已批准B3两处测试无提权等价改造；迁移统计helper改用同源 `pg_catalog.pg_stats`，Desktop Git fixture不再写配置并隔离继承模板。Go全量退出0，20077个通过事件、117个跳过分类保留；Desktop完整68文件/791项通过（不再排除package）。这只关闭两处离线测试阻塞，不等于实际Electron启动或所有依赖/平台条件均已覆盖。产品源码、迁移、数据库角色权限及现有服务均未改。

**此前12/04结论（历史）：代码落地、隔离基础Web验收、B1绑定接口与B2三个setup响应故障清理验收完成；当时桌面实际接入及业务发布未完成。** 原功能及E2E交付 `695176ae7`，B1计划交付 `afdb80654`；B2只补测试入口/实例HTTP依赖，没有改产品代码，复用生产源码 `6d9e06ac6` 已验证构建。B2实际3/3通过、0skip/重试，限定HTTP边界模拟，不宣称真实停服/断网自动清理保证。本轮新隔离服务已停止，不能把其测试端口当作当前业务入口。下列状态优先于后文原TDD步骤；原步骤/示例保留为历史实施说明，重新接续必须读实际提交源码及带日期裁决，不能复制旧示例覆盖已修复代码。特别是早期raw小写字段校验与简化E2E清理示例已被实际大小写校验、安全证明和失败清理取代。

| 工作项 | 当前状态 | 本地交付/证据 | 完成边界 |
| --- | --- | --- | --- |
| Task 1 请求意图与拒绝 | 已完成 | `41219494d`；最终 `cdaff9d17`；helper126项/race | 明确草案意图、运行时字段存在冲突、执行字段拒绝、大小写别名歧义 |
| Task 2 未绑定保存 | 已完成代码及定向验证 | `64f2f4d3f`、`00b9788cf`；定向204项涵盖 | 成员锁/普通创建兼容；不新增迁移或假runtime |
| Task 3 新触发门禁与历史恢复 | 已完成代码及定向验证 | `00b9788cf`；聊天qtx授权、rerun原子替代回归 | 保留历史queued/retrychild，不等于模型执行验收 |
| Task 4 Core契约/响应/草稿槽 | 已完成 | `5afd82331`；Core187文件/2490项 | 畸形成功拒绝、互斥请求、独立unbound槽 |
| Task 5 共享页面/六语言 | 已完成 | `3f49e4f93`；Views542文件/6704项、创建87项 | Web/Desktop共享源码；迟到响应/重复提交/复制seed回归 |
| Task 6 基础生产Web/API验收 | 已完成获准部分 | `e19e9b99d`、`695176ae7`；实际2/2、0skip/重试 | 保存/聊天拒绝；旧服务是HTTP模拟；10表清理0，新进程停止 |
| Task 6 / B1 绑定不执行 | 已完成获准部分 | `b1-binding-results.json`：1/1、0失败/skip/重试 | 正常PUT绑定、无Daemon fixture；配置保留、任务/消息/Builder计数不变、10表清理0 |
| Task 6 / B2 setup响应故障清理 | 已完成获准部分 | `b2-final-results.json`：3/3、0失败/skip/重试 | 上游真实写入后模拟503/响应体中断，精确恢复和清理0；非真实停服验证 |
| Task 6 / B3 离线等价改造 | 已完成获准部分 | `b3-go-full.jsonl`：退出0/20077通过事件/117skip；`b3-desktop-final.log`：68文件/791项 | 不GRANT/git config；原迁移/Git断言保留；测试数据及临时Git精确清理 |
| Task 6 / B3 隔离实际桌面 | 已完成获准部分 | `desktop-live-verified.json`：1/1、0skip/自动重试；`desktop-live-cleanup.json` | 当前机器真实Electron草案/标签/保存/失败输入；10表0/新进程停/独立根清理，非真实模型 |
| 未覆盖依赖/平台条件 | 待决定 | 117skip已分类 | 补验证或显式接受目标部署边界；不当作passed |
| 整体发布/岗位试点/Skill发布绑定 | 未完成 | 现有业务服务、试点项目与Mika保持 | 不因隔离验收通过自动上线或创建业务Agent |

### 已执行确认

- [x] Task 1–5实际源码分批本地提交，独立审查重要发现有对应RED→GREEN记录。
- [x] Core/Views/UI离线完整测试分别2490/6704/347项，shared/Web/Desktop及UI类型检查通过。
- [x] Desktop先前限定67文件/758项为历史；12/04获准等价fixture改造后完整68文件/791项通过，无排除/skip，类型检查与改动文件lint通过；不等于实际客户端运行。
- [x] 固定生产Web/API独立构建、进程/新库对应证明、两个基础场景及精确数据/进程清理完成。
- [x] B1单个绑定接口场景1/1通过、0skip/重试；本轮fresh证明和10表清理0、新进程停止均复查，未进行页面绑定按钮交互或真实模型执行。
- [x] B2三个限定HTTP响应故障3/3通过，恢复精确身份、9字段逐场景清理0及最终10表0；新服务已停，原3服务保持。
- [x] Go统计权限失败12/04已无提权修复，最新完整退出0且无失败；117skip逐项分类保留，Cursor本次通过但历史偶发超时不声称根治。原失败日志保留，不提权或放宽迁移断言。
- [ ] 完成下列剩余落地批次后再决定整体放行；此项不是已经取得的新授权。

## 0. 前置条件、边界与验证方式

### 已知基线

- 计划编写基线为 `0c585accd`；运行 API/Web 源码仍为 `29ca61a7b`。计划提交不更新运行版本。
- 项目 `e3bd3e06-6623-4ed6-9b1b-f94e9b3c5982` 已存在，负责人 dev；本计划不再次创建项目或修改负责人。
- Mika、其 Codex runtime、现有 Skill 草稿/发布指针/绑定以及机器人不属于实施对象。
- `251_agent_runtime_unbind.up.sql` 已允许 Agent 未绑定；`001_init.up.sql` 的 status 默认 offline，runtime_mode 合法值为 local/cloud。草案使用 local 占位，不声称已经选定运行环境。
- 当前 handler/service 的包级 TestMain 会在未配置时尝试默认数据库。`go test ./internal/handler -run ...` 不是无数据库检查。

### 12/02 实施进展（隔离分支，不代表运行服务升级）

- 请求纯验证已交付 `41219494d`，创建分支基础已交付 `64f2f4d3f`；现有项目/Skill/Mika与主工作树均不修改。
- 用户已独立授权新测试库创建、现有schema准备及测试数据写入/清理。现有native脚本创建并核验原不存在的 `multica_agent_draft_20261202_300`；测试显式加载隔离 `.env.worktree`，没有注册或回落 `env-exec` 默认环境，不访问业务/旧验收库。
- 已复现并修复：预检后成员撤销仍创建、聊天调用权限撤销仍写turn、rerun取消提交后替代入队失败丢失旧pending。采用现有成员行锁、qtx权限复检、事务外准备/事务内原子取消替代；历史retrychild和无绑定claim拒绝不改。回归证明省略替代插入会失败；原测试中的成功提交后解绑改为核验取消与替代同时可见，已提交queued记录由claim拒绝，不能误改为删除历史恢复。
- 最终定向200个leaf用例通过，0失败/skip；后端build/vet通过。后端全量并非绿灯：`TestIssuePropertiesBigramIndexBuildsOnlyWherePGBigmExists` 因测试角色无 `pg_statistic` 读取权限失败；`TestCursorExecuteReportsScannerOverflow` 全量一次5秒超时，原断言/超时独立复跑3次通过，未宣称根治。原日志保留，不提权、不跳过测试。
- 真实DB回归的旧rerun测试补入现有pool作为事务启动器，来源/session/trigger断言不降低。全量套件遗留账号按精确ID/email/name清理，用户/工作区/Agent/任务均0；schema及证据保留。
- 后端修复已按本地提交交付；12/02时Core尚未交付的记录已由下方12/03结果更新。Task 6真实E2E/部署仍未授权，整个草案功能不标为可用，不重复准备测试库或既有回归诊断。

### 12/03 Core 契约交付（Task 4）

- `5afd82331` 已本地交付9个Core文件：普通/草案互斥请求与公共导出、独立白名单构造、有限创建响应解析以及unbound独立存储槽。普通runtime仍必填；草案不带执行字段，包含普通类型未列出的MCP/连接应用字段也明确never；template仅保留规格已有非执行统计语义，不从普通上下文带入构造。
- 原3项构造/槽隔离失败、22项创建响应失败均经过RED→GREEN；静态审查发现非字面量MCP/连接应用禁用遗漏及已知系统文本畸形透传，补充编译/运行RED后修复。已知系统文本严格字符串，真正新增字段仍loose保留，旧starter能力测试使用完整合法创建fixture而不降低业务断言。
- 修复后Core187文件/2490项完整测试通过，无失败/跳过；Core、Views和Desktop类型检查通过。Core ESLint无错误，2条既有 `platform/core-provider.tsx` 警告保留。本轮只跑离线前端验证，不运行数据库、API/Web/Daemon或模型，也未打包、合并或推送；主工作树不变。
- 当时下一步Task 5的共享页面接入现已由下方结果更新。原后端全量权限及偶发超时限制仍保留，不能把Core绿灯写成整功能已完成。

### 12/03 共享草案保存交付（Task 5）

- `3f49e4f93` 已本地交付19文件：7个共享创建源码、6个测试及6份locale。chooser只传mode=draft，manual忽略运行时/复制/小队上下文；草案不自动选择/查询执行目录，只显示名称/说明/职责，不挂载模型/skill/权限/AI配置。成功单次保存后缓存、清unbound本槽、replace详情；普通/复制/Builder的原合同保持。
- 初始表单/恢复、提交/回跳、入口/控件均经过行为RED→GREEN。审查追加6项失败回归后修复：已提交成功的后处理异常不重新开放POST，mounted草案切复制不清掉已完成seed，迟到成功跨工作区/用户或卸载不清新作用域草案、不执行旧回调或导航。异步作用域已变化时原槽保留，避免未经归属确认修改持久数据；后续可由原工作区明确清理，不能误称所有旧槽必然已删。
- 完整Views542文件/6704项通过，创建区域14文件/87项通过；Core、Views、Web与Desktop全部类型检查通过。先前Web缺 `.source` 是离线安装禁postinstall未生成，运行现有 `pnpm --filter @multica/web mdx` 后通过；不是修改TS断言、类型cast或启动Next。新增RTL/ApiError测试参数错误已修正，失败记录保留。
- 六locale草案3键一致、原其它文案未变。Views lint无错误，20条既有警告及Builder-cache测试act提示保留；审查仅有嵌套三元/紧凑字段复制可读性建议延后。生成内容、验证日志和worktree保留，主工作树/认证/Mika/Skill不变。本批没有数据库读写、服务切换、真实E2E、模型、打包、合并或推送。
- Task 6仍未完成：隔离E2E入口的后续静态交付见下；真实浏览器执行及API/Web新版本切换需独立授权。新草案能力尚未在现有运行服务可用，最终全分支放行、历史后端全量缺口均不由本批绿灯替代。

### 12/03 隔离验收入口与最终审查（Task 6，静态部分）

- 新增 `e2e/agent-draft.spec.ts` 三场景：真实保存和无绑定聊天拒绝前后只读计数、绑定独立无Daemon测试runtime不产生任务、旧服务器HTTP模拟拒绝保留表单。严格类型检查和Playwright静态收集通过；实际浏览器执行0，不能把3项收集或HTTP模拟写成真实验收通过。绑定fixture是测试数据直插，不是用户侧标准离线运行时入口。
- 最终独立静态审查确认4项重要问题。后端大小写键绕过已在 `cdaff9d17` 修复：Go typed解码与raw校验统一EqualFold，意图/敏感执行字段多大小写别名歧义拒绝；pure126项/race、handler/service定向204项通过。普通创建执行字段不扩大校验。Go最新全量20075通过事件、117跳过、1项失败：`TestIssuePropertiesBigramIndexBuildsOnlyWherePGBigmExists` 仍因pg_statistic权限失败；Cursor本次通过但历史偶发超时并未宣称根治。build/vet通过，精确清理本次7个套件残留用户后用户/空间/Agent/任务0，schema保留。
- 验收安全规则独立Node测试12项RED→GREEN：拒绝DB URL中host/port/database/options等覆盖，仅允许已列SSL值；必须精确批准新库实例。服务commit与独立DB连接不证明API实际目标相同，因此默认缺独立进程/数据库检查凭据就fail-closed，不发登录首写。未添加泄露DSN的health字段，不自动伪造检查记录。
- 实际执行前，在另行获准的准备阶段核验真实API监听进程与数据库有效配置，在worktree内提供 `MULTICA_AGENT_DRAFT_SERVICE_PROOF` JSON文件。字段为 `pid`、`commit`（40位）、`started_at`（与health匹配）、`api_origin`、`web_origin`、`database_target`（仅host/port/database/user，无密码）、`verified_at`、`verification="authorized-process-database-inspection"`。凭据需10分钟内新鲜且与当前health/端点一致；这是独立授权检查的记录，不是文件存在或manifest配置就自动证明运行归属。该准备尚未开展，当前无可执行凭据。
- 运行子进程还需显式 `MULTICA_RUN_AGENT_DRAFT_ACCEPTANCE=1`、`PLAYWRIGHT_BASE_URL`、`NEXT_PUBLIC_API_URL`、`DATABASE_URL`及 `MULTICA_AGENT_DRAFT_ACCEPTANCE_COMMIT`；额外绑定fixture需另批 `MULTICA_AGENT_DRAFT_BINDING_FIXTURES=1`。不写入现有env。默认无授权不运行，无凭据停止；禁止自动提权、启动/切换服务、真实模型或试点配置。
- 失败setup清理补入草案专用fixture方法：首写前记唯一email/slug不存在和DB开始时间，响应中途失败也恢复开始后精确账号/空间及唯一owner；空间走正常API删除，账号/验证码按精确ID/email及时间清理，最终验证码/任务/消息也复查。纯归属规则经过Node验证，真实邮件失败/响应丢失后的清理尚未实际演练。无法证明归属或网络不可达则聚合报错保留证据，不宽泛删除或误称零残留。
- 最终全分支审查已开展、修复的验证方式如上；次要可读性和普通路径更多畸形组合补测仍延后。Task 6真实验收、生产CSS/浏览器、Desktop运行接入及最终发布门禁仍待完成。保留所有历史日志，不推送/合并/部署，不把独立测试库数据清理误称真实E2E清理。

### 12/03 UI/Desktop 离线补充门禁

- 在 `e19e9b99d` 累计源码上，UI完整9文件/347测试通过，UI类型检查通过；未修改UI或桌面源码。
- Desktop离线测试67文件/758项通过，显式排除 `scripts/package.test.mjs`，不能写成Desktop全量绿灯。该文件的版本推导integration fixture会在系统临时目录建Git仓库、写Git配置并提交；本轮未执行该文件，也未改写其断言以解除门禁。其余测试已核对Electron/Daemon执行接口mock，不启动真实客户端、执行器或API。
- Desktop既有 `runtime-config-loader.test.ts` 在系统临时目录创建配置fixture且没有afterEach清理；本轮不宽泛扫描/删除历史临时文件。此处仅测试fixture，不是用户 `desktop.json` 或运行服务配置变更。
- 日志为本计划目录 `ui-offline-full.log`、`ui-offline-types.log`、`desktop-offline-scoped.log`，实际退出码均0。主与隔离工作树无源码改动，未读取业务数据库或启动任何服务；真实浏览器场景执行数仍0。下一步需独立批准隔离API/Web构建启动、进程/新库对应证明及浏览器身份/空间写入与清理；绑定fixture仍需额外批准，现有服务/业务/Skill/Mika/模型预算不纳入。

### 12/03 获准基础浏览器验收

- 用户新增授权仅基础验收：在既有隔离工作树/新测试库构建与启动独立API/Web、验证对应进程数据库身份、执行保存/拒绝与旧服务器HTTP模拟两场景，并精确清理测试账号/验证码/空间/草案/空会话。绑定fixture、Daemon/Electron、Skill/Mika、模型、旧服务切换及发布均未授权。
- 固定源码 `6d9e06ac6` 的Go二进制和生产Next Web构建通过，API18300、Web13300启动前确认空闲；不复制主env，API只注入原批准DATABASE_URL及必要开发变量，没有外部邮件、云、渠道或模型密钥。Next独立产物 `.next/agent-draft-basic-20261203` 保留，自动改动的2个类型路径文件已精确恢复。
- 原managed `up` 会自动gc别的环境、重写env/验证代码与自动登录，超出本次授权；本次裁决使用标准固定Go二进制/Next start显式子进程与独立端口，不运行managed生命周期。主服务未重启或接管，只有已记录并重复核验归属的新进程被停止。
- 新API health PID/commit/start及工作目录与本轮固定二进制匹配；API实际TCP数据库客户端端口经lsof观察，与Postgres `pg_stat_activity` 的client_port/application_name/库名/账号逐一一致。新Web监听PID属于本轮launcher且代理health返回同一API PID；独立进程/数据库proof由该只读观察形成，不以manifest自证。已验证生产CSS包含草案使用的space-y-8/sticky/min-h-44/flex-wrap/pe-chat-launcher；不称Desktop运行验证。
- 首轮真实执行1通过1失败：保存/聊天拒绝全部通过，旧服务器模拟因Next额外路由播报alert造成locator歧义；内部AggregateError原因此前未进入Playwright报告。单独诊断复现后，保留聚合错误并显示内部消息，表单错误按精确文本唯一/可见/完整断言定位，不使用first/force或删除业务断言。最终两场景2/2通过，0失败/跳过/重试，绑定场景未运行。旧服务场景仍是HTTP模拟，不是启动旧后端。
- 真实保存只新增一个私有未绑定offline Agent，运行时/系统Builder/Skill绑定/任务/消息均0；显式创建空会话后发送返回409+agent_runtime_required，消息/任务/会话updated_at不变；GET详情、持久化配置和未绑定提示通过。模拟400失败保留名称与可保存表单，POST仅1次，数据库计数不变。
- 本轮所有场景（含失败诊断）均执行精确finally清理；最终只读复查用户/验证码/工作区/成员/Agent/runtime/Skill绑定/任务/会话/消息10表均0，schema保留。API20728及Web launcher20753进程已按归属停止，18300/13300释放，既有API22374/18257保持运行，未停止或启动Daemon。日志/JSON/脱敏proof保留在本计划目录，过期/进程停止后的proof不可复用。
- 证据：basic-api-build.log、basic-web-build.log、basic-service-observation.json、basic-browser-run.log（初始失败）、basic-browser-diagnostic.log（确证原因）、basic-browser-final.json（2通过）、basic-acceptance-cleanup.json、basic-final-types.log。本次没有提升数据库角色、全Go重跑、生产发布或试点Agent写入。Task6基础浏览器部分完成，绑定/异常setup网络故障演练、Desktop实际接入/全量package fixture、最终发布门禁仍pending；既有pg_statistic失败与117skip以及Cursor历史间歇超时继续保留。

### 实施授权门槛

1. 用户选择实施方式后，先核验/建立隔离 worktree；保持主工作树及本机运行服务不变。不要执行 `git clean -fdx` 或清理桌面产物。
2. 纯 helper、Core/Views单元测试和类型/静态检查可以在实施 worktree 内运行，不调用真实 Agent。
3. 在执行 handler/service DB 集成测试前，必须取得独立测试数据库的创建/fixture写入/清理范围授权，确认环境指向新测试库且所需 schema 已由获准步骤准备。不沿用 `multica_review_test_20261111` 或生产库；不使用错误变量 `TEST_DATABASE_URL`。
4. DB 环境的明确名称采用 `agent-draft-20261202`。仅在该环境已被批准并登记后使用 `make env-exec`；环境不存在时停止，不通过默认环境回落补齐。
5. 默认不运行 `make test`、`make check`、`make check-worktree`：这些入口可能准备数据库、应用迁移或启动服务。不得把名称中含 check 理解为只读。
6. 新 E2E 只收集。实际运行需要新批准的专用身份/空间写入清理及服务范围；与12/01已结束的验收授权分开。暂不启动 Electron、Daemon，不发布 Skill或执行模型。
7. 逐批显式暂存文件、检查差异和准确范围，按既有授权仅本地提交，不推送/合并/部署。新增设计功能的实际试点Agent要在实现验收后另行确认。

### 日志与构建规则

本计划产物/日志使用 `.superpowers/sdd/2026-12-02-unbound-agent-draft-implementation/`，不删除或覆盖前轮证据。测试输出重定向日志，保留退出码；skip不能当数据库验证通过。

前端单测可以使用累计提交源码快照；生产CSS验证不能在父仓库 ignored archive 目录中直接认 build退出0为成功。使用正常Git源码的隔离输出和显式端点，核验工具类与版本身份。不要改安全shim或原 `.env`；Next自动修改的类型路径只恢复本轮确证变化。

### 测试命令约定

以下命令在实施 worktree 根目录运行，执行前确认正确cwd：

- 无数据库：`go -C server test internal/handler/agent_draft.go internal/handler/agent_draft_test.go -count=1`，只编译两个自包含文件，不进入 handler TestMain。
- 获准DB：`make env-exec ARGS='agent-draft-20261202 -- bash scripts/go-test-with-agent-cli-guard.sh -- go -C server test -p 1 -parallel 1 ./internal/handler ./internal/service -run AgentDraft -count=1'`。
- CLI guard只拦截已登记命令，不是完整网络隔离；fixtures使用无真实Daemon的runtime，MCP/外部服务用测试替身，不解析或执行用户已安装CLI。
- Core：`pnpm --filter @multica/core test --maxWorkers=1`、`pnpm --filter @multica/core typecheck`。
- Views：`pnpm --filter @multica/views test --maxWorkers=1`、`pnpm --filter @multica/views typecheck`。

## 1. 文件与接口地图

| 工作单元 | 文件 | 责任 |
| --- | --- | --- |
| 请求验证 | 新增 `server/internal/handler/agent_draft.go`、`agent_draft_test.go` | 独立 raw JSON 意图/空值校验，无HTTP/数据库依赖 |
| 创建分支 | 修改 `server/internal/handler/agent.go`；新增 `agent_draft_create_test.go` | 原事务内保存未绑定Agent，普通创建校验不变 |
| 执行拒绝 | `server/internal/service/task.go`、`server/internal/handler/chat.go`、`task_lifecycle.go`；对应新草案门禁测试 | Chat事务拒绝结构化；rerun在清理前拒绝未绑定 |
| Core | `packages/core/types/agent.ts`、`api/schemas.ts`、`api/client.ts`、`agents/draft.ts`、`agents/manual-draft-store.ts`及旁测 | 互斥请求、有限解析、草案字段白名单、本地槽隔离 |
| 共享创建流程 | `packages/views/agents/create/choose-runtime-page.tsx`、`manual-create-agent-page.tsx`、`use-create-agent-form.ts`、`use-create-agent-submit.ts`、`use-manual-draft-sync.ts`、`agent-configuration-panel.tsx`、`create-agent-footer.tsx`及旁测 | 显式模式，无自动runtime/Builder/Skill/Squad，成功到详情 |
| 文案 | `packages/views/locales/{en,fr,ja,ko,zh-Hans,zh-Hant}/agents.json` | 新入口/保存中/保存按钮，六语言一致 |
| 集成验收 | 新增 `e2e/agent-draft.spec.ts`；现有Web手工route、Desktop routes只核对 | 专用数据真实验收入口；不新增全局route或桌面状态 |

固定新接口：

- Go：`validateAgentDraftRequest(rawFields map[string]json.RawMessage) (bool, error)`；错误类型 `agentDraftRequestError` 带 ReasonCode、Message。
- Go：`ErrRerunAgentNoRuntime` 只用于手工rerun拒绝；不改 `CreateRetryTask` 或历史 retry sentinel。
- Core：`CreateBoundAgentRequest`、`CreateAgentDraftRequest`、`CreateAgentRequest` union；`buildCreateAgentDraftRequest(draft: AgentDraft)`。
- 存储：`manualDraftOwner(duplicateId: string | null, mode?: "bound" | "draft")`；sync/clear使用同一mode。
- 页面：查询参数 `mode=draft` 是唯一草案意图；不会把单纯缺runtime当草案。
- 表单/submit/panel/footer：统一可选 `mode: "bound" | "draft"`（默认 bound）。不要让Task5传 `saveAsDraft` 而Task4定义 `draftMode`。

## Task 1：独立草案请求验证

**Files:** Create `server/internal/handler/agent_draft.go`、`server/internal/handler/agent_draft_test.go`。

### RED

- [ ] 写自包含测试文件，package handler，只导入 encoding/json、errors、testing。表驱动覆盖：普通省略/false；true且无runtime；true搭配runtime缺省之外的空串/null/有效ID；意图null/数字/字符串；每个执行字段空值与非空。测试反例必须命中真实验证helper，不只判断mock。

基础测试内容：

```go
package handler

import (
    "encoding/json"
    "errors"
    "testing"
)

func TestAgentDraftIntent(t *testing.T) {
    cases := []struct {
        payload string
        draft bool
        code string
    }{
        {`{"name":"Engineer"}`, false, ""},
        {`{"save_as_draft":false,"runtime_id":"runtime-1"}`, false, ""},
        {`{"save_as_draft":true}`, true, ""},
        {`{"save_as_draft":null}`, false, "agent_draft_invalid_intent"},
        {`{"save_as_draft":"true"}`, false, "agent_draft_invalid_intent"},
        {`{"save_as_draft":1}`, false, "agent_draft_invalid_intent"},
        {`{"save_as_draft":true,"runtime_id":""}`, false, "agent_draft_runtime_conflict"},
        {`{"save_as_draft":true,"runtime_id":null}`, false, "agent_draft_runtime_conflict"},
        {`{"save_as_draft":true,"runtime_id":"runtime-1"}`, false, "agent_draft_runtime_conflict"},
        {`{"save_as_draft":true,"model":"codex"}`, false, "agent_draft_execution_config_not_allowed"},
        {`{"save_as_draft":true,"skill_ids":["skill-1"]}`, false, "agent_draft_execution_config_not_allowed"},
        {`{"save_as_draft":true,"custom_args":{},"model":""}`, false, "agent_draft_execution_config_not_allowed"},
        {`{"save_as_draft":true,"runtime_config":{},"custom_args":[],"model":""}`, true, ""},
    }
    for _, tc := range cases {
        t.Run(tc.payload, func(t *testing.T) {
            var raw map[string]json.RawMessage
            if err := json.Unmarshal([]byte(tc.payload), &raw); err != nil { t.Fatal(err) }
            draft, err := validateAgentDraftRequest(raw)
            if tc.code == "" {
                if err != nil || draft != tc.draft { t.Fatalf("draft=%v err=%v", draft, err) }
                return
            }
            var detail *agentDraftRequestError
            if !errors.As(err, &detail) || detail.ReasonCode != tc.code {
                t.Fatalf("want %s, got %v", tc.code, err)
            }
        })
    }
}
```

- [ ] 对 runtime_config/custom_env/mcp_config 的 `{}`/null vs非空对象，custom_args/composio_toolkit_allowlist/skill_ids/conversation_starters 的 `[]`/null vs非空数组，model/thinking_level/service_tier 的 `""`/null vs非空字符串各加入表驱动用例。不能把 `" "` 当空串。
- [ ] 先执行 `go -C server test internal/handler/agent_draft_test.go -count=1`。
  **Expected:** 编译失败指出 `validateAgentDraftRequest` / `agentDraftRequestError` 未定义。没有DB初始化。记录日志，不能称行为RED已完整验证；后续错误码反例再验证。

### GREEN

- [ ] 写纯helper，使用 raw字段存在性判定，错误优先顺序为意图 → runtime冲突 → 执行字段。具体实现：

```go
package handler

import (
    "encoding/json"
    "fmt"
)

type agentDraftRequestError struct {
    ReasonCode string
    Message string
}

func (e *agentDraftRequestError) Error() string { return e.Message }

func validateAgentDraftRequest(rawFields map[string]json.RawMessage) (bool, error) {
    fail := func(code, message string) (bool, error) {
        return false, &agentDraftRequestError{ReasonCode: code, Message: message}
    }
    raw, present := rawFields["save_as_draft"]
    if !present { return false, nil }
    var value any
    if err := json.Unmarshal(raw, &value); err != nil {
        return fail("agent_draft_invalid_intent", "save_as_draft must be a boolean")
    }
    draft, ok := value.(bool)
    if !ok { return fail("agent_draft_invalid_intent", "save_as_draft must be a boolean") }
    if !draft { return false, nil }
    if _, present := rawFields["runtime_id"]; present {
        return fail("agent_draft_runtime_conflict", "omit runtime_id when saving an Agent draft")
    }
    fields := []struct { name, kind string }{
        {"runtime_config", "object"}, {"custom_env", "object"}, {"mcp_config", "object"},
        {"custom_args", "array"}, {"composio_toolkit_allowlist", "array"},
        {"skill_ids", "array"}, {"conversation_starters", "array"},
        {"model", "string"}, {"thinking_level", "string"}, {"service_tier", "string"},
    }
    for _, field := range fields {
        raw, present := rawFields[field.name]
        if !present { continue }
        var v any
        if err := json.Unmarshal(raw, &v); err != nil {
            return fail("agent_draft_execution_config_not_allowed", "invalid draft field: "+field.name)
        }
        if v == nil { continue }
        empty := false
        switch field.kind {
        case "object":
            x, ok := v.(map[string]any); empty = ok && len(x) == 0
        case "array":
            x, ok := v.([]any); empty = ok && len(x) == 0
        case "string":
            x, ok := v.(string); empty = ok && x == ""
        }
        if !empty {
            return fail("agent_draft_execution_config_not_allowed",
                fmt.Sprintf("%s must be empty or omitted when saving an Agent draft", field.name))
        }
    }
    return true, nil
}
```

- [ ] 执行本计划无数据库helper命令。
  **Expected:** 全矩阵通过，无DB连接；将runtime存在性判定临时删除时冲突测试必须失败，再恢复验证。不要把handler全部测试运行作为此纯helper步骤。
- [ ] 本地提交：`git add -- server/internal/handler/agent_draft.go server/internal/handler/agent_draft_test.go && git diff --cached --check && git commit -m "feat(agent): validate explicit unbound draft intent"`。
  **Expected:** 只包含两个文件；产品创建仍未改变。

## Task 2：普通 Agent 的无运行时创建分支

**Files:** Modify `server/internal/handler/agent.go`。Create `server/internal/handler/agent_draft_create_test.go`。Test原 `agent_concurrency_test.go`、runtime binding/visibility及provider字段校验。

### RED（需已批准测试DB）

- [ ] 使用 `server/internal/testutil` 的 `Call(t,h,req).Want(...).JSON(&out)` 和 `Fixture` 建立只属于测试的新工作区/成员。普通请求仍用现有 `newRequest` / 工作区context助手；不改包级TestMain来借用业务身份。
- [ ] 新增 `TestAgentDraftCreate_UnboundHasNoExecutionSideEffects`：POST `{name:"Draft Engineer",instructions:"read-only design",save_as_draft:true}`。先注册创建后Agent的准确ID清理；断言201、runtime_id空串/runtime_bound=false/status=offline/runtime_mode=local、owner等于调用用户；GetAgent的RuntimeID.Valid=false，权限private；runtime/Skill绑定/task/builder/chat计数前后不变。
- [ ] 新增 `TestAgentDraftCreate_RejectsRuntimeAndExecutionFields`，通过原HTTP解码完整执行Task1矩阵；错误类型字段在typed decode阶段失败也必须400且无新Agent。
- [ ] 新增 `TestAgentDraftCreate_BoundContractUnchanged`：普通缺runtime必填失败；无效/跨workspace/private拒绝；有效runtime成功；名称冲突、头像/描述/并发数/权限校验维持。
- [ ] 运行获准DB定向命令。
  **Expected:** 新无runtime成功用例原接口返回400而失败；旧bound控制用例按旧契约通过。若数据库不可用/用例skip，停止，不能判GREEN。

### GREEN

- [ ] 在CreateAgentRequest增加 `SaveAsDraft bool`。在 `rawFields` 解码成功且取得owner后调用Task1 helper；用 `errors.As` 区分该错误，`writeJSON(w,400,map[string]string{"error":detail.Message,"reason_code":detail.ReasonCode})`。typed错误依旧generic400。
- [ ] 普通必填检查改为 `if !saveAsDraft && req.RuntimeID == ""`。保留名称、描述、conversation starters、并发数、member及permission校验。草案运行字段原始校验通过后才规范化为空，不先清洗输入。
- [ ] runtimeUUID、runtime行声明移到两个分支共同可用处；仅普通分支解析/查询真实runtime及调用provider参数验证。草案不要为方便构造虚假的runtime ID/响应。
- [ ] 复用原 `rc/ce/ca/sp/mc` 序列化及空值规则；SkillIDs草案为空，普通skillUUIDs检查保持；workspace事务锁共同保留，runtime锁/访问复检只在普通分支。
- [ ] 在INSERT前显式分离绑定值：

```go
runtimeMode := "local"
var runtimeID pgtype.UUID
if !saveAsDraft {
    runtimeMode = runtime.RuntimeMode
    runtimeID = runtime.ID
}
```

  在现有 `db.CreateAgentParams` 将 RuntimeMode/RuntimeID替换为这两个值；其余owner、permission、SkillIDs规则不变。INSERT仍用既有offline默认，若集成测试显示默认不符，先核验实际迁移，不补新迁移或直接改变业务DB。
- [ ] 在线状态协调条件改为 `if !saveAsDraft && runtime.Status == "online"`；201响应沿用 `agentToResponse`、权限projection及AgentCreated事件。不创建Builder/chat/squad/resource。
- [ ] 运行新矩阵以及原bound/provider回归；执行 `go -C server build ./...`。
  **Expected:** 新草案成功且副作用计数不变；原普通/隐私/provider校验全部通过；无sqlc源变更，不运行migration。
- [ ] 精确暂存 `agent.go`、新测试并提交 `feat(agent): persist unbound configuration drafts`。拒绝未授权DB测试时本任务保持未完成，不跳过集成门禁直接宣称交付。

## Task 3：新触发拒绝与历史恢复合同

**Files:** Modify `server/internal/service/task.go`、`server/internal/handler/chat.go`、`server/internal/handler/task_lifecycle.go`。Create `server/internal/service/agent_draft_admission_test.go`、`server/internal/handler/agent_draft_admission_test.go`。Test `agent_runtime_required_test.go`、`runtime_retry_binding_test.go`、`rerun_queue_behind_active_test.go`。

### RED

- [ ] 使用Task2真实handler创建born-unbound Agent，不通过临时runtime解绑模拟新保存草案。新增 `TestAgentDraftAdmission_ChatTransactionRuntimeRefusal`：控制service入参先含有效runtime但DB carrier已无绑定，调用原SendDirectChatMessage；HTTP结果409含agent_runtime_required，task/message/attachments/session更新时间不变。provider/MCP网络用测试替身。
- [ ] 新增 `TestAgentDraftAdmission_RerunDoesNotClearPending`：测试专用旧queued行和Agent解绑，调用RerunIssue；断言runtime-required拒绝、旧queued状态/内容/receipt不变，无task/message/取消事件新增。权限拒绝须先于runtime理由，防私有对象枚举。
- [ ] 同矩阵验证issue分配/推进/mention可按原合同保存非执行数据但task计数不增加；active Autopilot/run_only、用户wakeup、系统child/squad target不可为草案派发。
- [ ] 验证新草案绑定有效专用runtime动作不产生任务；非法/跨workspace/无权目标拒绝且岗位职责不丢失。
- [ ] 定向执行新测试。
  **Expected:** Chat事务返回无reason_code、rerun先清pending等原缺陷会使相关断言失败。其他入口已有正确行为的测试是回归控制，不冒称均为新增RED。

### GREEN

- [ ] `SendDirectChatMessage` 在buildRuntimeMCPOverlay之前增加现有archived/runtime防线，并保留事务内carrier锁/复检：

```go
if agent.ArchivedAt.Valid { return nil, ErrChatTaskAgentArchived }
if !agent.RuntimeID.Valid { return nil, ErrChatTaskAgentNoRuntime }
```

- [ ] handler `SendChatMessage` 的 `ErrChatTaskAgentNoRuntime` 分支改为：

```go
h.writeDispatchBlocked(w, http.StatusConflict, ReasonAgentRuntimeRequired)
```

- [ ] 在task.go错误声明区增加 `ErrRerunAgentNoRuntime = errors.New("rerun agent has no runtime")`。RerunIssue解析历史source/current assignee目标之后，共同加载targetAgent，权限检查保持在最前，随后无runtime返回该sentinel；不是读取当前assignee来替代历史sourceAgent。
- [ ] 12/02 实施修正：原计划仅锁定取消事务，不能防止取消提交后、替代入队前解绑造成旧pending丢失。保留已复现的RED，将人工rerun改为事务前准备归因、overlay、comment/HEAD及创建参数；同一事务内锁定Agent、用qtx复核权限/绑定/配置、cancel/settle并插入替代任务。任一步失败整体回滚，成功提交后才广播取消/排队并通知；不再采用独立取消提交及第二次清理。复用现有query，不改自动retrychild。配置在准备后发生变化时安全拒绝，旧pending不动，网络不得进入持锁事务。
- [ ] 创建事务复用现有成员FOR SHARE查询，在workspace锁后、runtime锁前复读成员与角色；覆盖预检后成员撤销RED。Chat调用门禁在carrier锁内用事务Queries重新评估，handler预检先权限后readiness；保留既有A2A/system规则，不使用缓存或外部池绕出事务。
- [ ] handler RerunIssue错误映射在generic400前新增：

```go
if errors.Is(err, service.ErrRerunAgentNoRuntime) {
    h.writeDispatchBlocked(w, http.StatusConflict, ReasonAgentRuntimeRequired)
    return
}
```

- [ ] `CreateRetryTask`、FailTask、MaybeRetryFailedTask的历史child合同不改；现有claim仍核验当前绑定。issue/Autopilot/wakeup已有理由结构不全局统一，仅修明确会为无runtime目标执行/误报派发的缺口。新增修改必须配对应失败用例，不扩大成调度系统重写。
- [ ] 获准环境运行 `-run 'AgentDraft|UnboundAgent|RetryPreservesChildAcrossRuntimeBindingChanges|Rerun' -p 1 -parallel 1` 的handler/service套件。
  **Expected:** 新拒绝/并发复检和旧恢复child保留全部通过，无skip；普通rerun pending替换与active排队控制不退化。未绑定不实际执行不等于历史队列全部删除。
- [ ] 本地提交 `fix(agent): reject unbound execution before turn mutations`，只暂存上述实际改动及旁测。

## Task 4：Core 互斥请求、有限响应解析与草稿槽

**Files:** Modify `packages/core/types/agent.ts`、`api/client.ts`、`api/schemas.ts`、`agents/draft.ts`、`agents/manual-draft-store.ts`。Test `api/client.test.ts`、`api/schema.test.ts`、`agents/draft.test.ts`、`agents/manual-draft-store.test.ts`、`workspace/queries.test.ts`。Export新增helper沿用 `packages/core/agents/index.ts`。

### RED

- [ ] 在draft.test.ts写独立构造测试（import补 `buildCreateAgentDraftRequest`）：

```ts
it("builds an unbound private request without carrying execution config", () => {
  const draft = { ...EMPTY_AGENT_DRAFT, name: " Engineer ", description: " Design ", instructions: "Read only" };
  expect(buildCreateAgentDraftRequest(draft)).toEqual({
    name: "Engineer", description: "Design", instructions: "Read only",
    save_as_draft: true, permission_mode: "private",
  });
});
```

- [ ] API真实fetch mock返回完整创建响应；无ID、缺workspace、非字符串ID、无runtime字段、true绑定与空runtime矛盾、草案返回非空runtime必须拒绝。旧服务器400返回不触发第二次POST。保留conversation-starter能力检查测试，但将原create响应 `{id}` 替身改成明确完整Agent（旧update测试可继续独立用原响应），不是修改断言放行。
- [ ] manual-draft-store加入：`manualDraftOwner(null,"draft") !== manualDraftOwner(null)`，存/删草案槽不影响blank或duplicate槽；带runtime/model的旧blank草稿不得恢复到草案模式。
- [ ] 定向运行core `agents/draft.test.ts api/client.test.ts agents/manual-draft-store.test.ts --maxWorkers=1`。
  **Expected:** 新helper/模式未定义或新不变量测试失败；记录具体RED，不要求旧行为测试失败。

### GREEN

- [ ] 原CreateAgentRequest接口重命名CreateBoundAgentRequest并新增 `save_as_draft?: false`，普通runtime_id仍必填。以 `Pick` 复用可保存字段构造互斥类型：

```ts
export type CreateAgentDraftRequest = Pick<CreateBoundAgentRequest,
  "name" | "description" | "instructions" | "avatar_url" | "visibility" |
  "permission_mode" | "invocation_targets" | "max_concurrent_tasks"
> & { save_as_draft: true; runtime_id?: never };
export type CreateAgentRequest = CreateBoundAgentRequest | CreateAgentDraftRequest;
```

  需要访问conversation_starters等原字段的helpers先窄化到bound，不能通过as cast解除union检查；加编译用 `@ts-expect-error` 覆盖普通缺runtime/草案带runtime或model，并检查expect-error被实际使用。
- [ ] 独立草案构造：

```ts
export function buildCreateAgentDraftRequest(draft: AgentDraft): CreateAgentDraftRequest {
  return {
    name: draft.name.trim(), description: draft.description.trim(),
    instructions: draft.instructions, save_as_draft: true, permission_mode: "private",
    ...(draft.avatarUrl ? { avatar_url: draft.avatarUrl } : {}),
  };
}
```

  不把普通draft的Skill/model/runtime/permission targets静默带入；页面明确禁止把普通模式draft拿来保存，无复制/模板路径。
- [ ] `api/schemas.ts` 新增 `AgentCreateResponseSchema` 为 `z.looseObject`：必需非空string `id/workspace_id/name` 和string `runtime_id`，`runtime_bound` 可选bool；status为原已知enum，未知回退offline；runtime_mode合法local/cloud。按 `Agent` Required字段对description/instructions/runtime_config/custom_args/avatar_url/model/owner_id/skills/权限目标/日期/归档字段提供兼容默认或验证，保留unknown字段。私有权限是缺失时的fail-closed默认；不是用 `{id}` 缓存完整Agent。
- [ ] 创建只读取一次真实JSON，有限schema解析后额外校验草案未绑定状态：

```ts
const raw = await this.fetch<unknown>("/api/agents", { method: "POST", body: JSON.stringify(data) });
const parsed = parseWithFallback<Agent | null>(raw, AgentCreateResponseSchema, null, { endpoint: "createAgent" });
if (!parsed) throw new Error("Invalid Agent creation response");
if (data.save_as_draft === true &&
    (parsed.runtime_id !== "" || parsed.runtime_bound === true || parsed.status !== "offline")) {
  throw new Error("Invalid unbound Agent draft response");
}
return parsed;
```

  该代码替换原fetch return，不再重复请求。普通create里缺runtime_bound的旧服务可按runtime_id兼容；矛盾信号不能包装成ready。保留原starter capability guard且不对草案错误访问不存在字段。
- [ ] 存储 `manualDraftOwner(duplicateId,mode="bound")`：draft返回固定 `unbound`，bound保持blank/duplicate原值。setManualDraftEntry逻辑不改；存储namespace沿用workspace和登出清理，不声称已有userID namespace。
- [ ] 运行Core全量/类型及限定eslint。
  **Expected:** 全量无新增失败；创建畸形响应拒绝；真实有效bound与草案返回保持完整缓存字段；新参数调用者编译通过。
- [ ] 本地提交 `feat(core): add typed unbound Agent draft contract`，精确暂存源码与测试，Core不能依赖UI或浏览器storage API。

## Task 5：Web/Desktop 共用草案保存流程

**Files:** 参见文件地图的8个shared创建文件、6个locale文件；旁测使用现有 `manual-create-agent-page.test.tsx`、`use-create-agent-submit.test.tsx`、`use-manual-draft-sync.test.tsx`、`create-agent-ui.test.ts`。Create `choose-runtime-draft.test.tsx`、`use-create-agent-form.test.tsx`（只在需要新canonical层时创建）。

### RED

- [ ] 在现有manual page测试补：

```ts
it("stays in manual draft mode without a runtime", () => {
  nav.searchParams = new URLSearchParams("mode=draft");
  mount();
  expect(nav.replace).not.toHaveBeenCalled();
});
```

- [ ] 在submit hook的现有wrapper及CREATED_AGENT fixture基础上补：

```ts
it("saves an unbound draft directly into the detail route", async () => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const agent = { ...CREATED_AGENT, runtime_id: "", runtime_bound: false, status: "offline" as const,
    permission_mode: "private" as const, visibility: "private" as const, invocation_targets: [] };
  mockCreateAgent.mockResolvedValue(agent);
  const { result } = renderHook(() => useCreateAgentSubmit({
    mode: "draft", draft: { ...EMPTY_AGENT_DRAFT, name: "Engineer" }, runtimeId: null, squadId: "squad-1",
  }), { wrapper: wrapper(qc) });
  await act(async () => { await result.current.create(); });
  expect(mockCreateAgent).toHaveBeenCalledExactlyOnceWith({
    name: "Engineer", description: "", instructions: "", save_as_draft: true, permission_mode: "private",
  });
  expect(mockReplace).toHaveBeenCalledExactlyOnceWith("/acme/agents/agent-new");
});
```

  原api mock的addSquadMember改为命名可断言mock，并补 `not.toHaveBeenCalled`；不是仅看导航就认未入Squad。失败用ApiError400验证formError与输入保留、没有cache/clear/nav。
- [ ] form实测mode=draft且在线runtime存在也不自动填runtime；runtime/member/Skill query在草案模式disabled、名称为空/说明超长禁保存。sync用真store验证restore/save/clear都同unbound槽，blank/duplicate原样。
- [ ] chooser从带squad/runtime/duplicate query选择草案，最终只有 `mode=draft`；直接手工缺runtime仍回原选择页。真实panel渲染验证无模型/Skill/starters/权限picker及AI按钮，职责仍可编辑。
- [ ] 定向Views测试。
  **Expected:** 原runtime guard回跳、submit不提交或去done、store槽污染等新断言失败；不要通过删普通路径断言修绿。

### GREEN

- [ ] chooser仅构造 `paths.newAgentManual() + "?mode=draft"`，不用复制location query；现有路径函数无需为了单一参数扩展通用query框架。
- [ ] manual里从 `navigation.searchParams.get("mode") === "draft"` 取得mode；该mode将runtimeParam/duplicateId/squadId归null，忽略执行上下文。needsRuntime只影响bound；duplicate seeding和agentList query在draft不触发，AI按钮不可见且askAi有mode前置拒绝。
- [ ] `useCreateAgentForm({mode,runtimeSeed})` 草案seed为ready=true/runtimeId=""/fallbackToFirstUsable=false；runtime/member/Skill query用enabled限制。返回draftReady草案只看说明长度和安全字段，不要求selectedRuntime。名称非空由现有按钮逻辑检查；runtime-independent权限默认private。
- [ ] `AgentConfigurationPanel({mode="bound"})` 草案只渲染现有名称/说明/职责控件；不挂载会查询runtime或自动清理model的执行sections。名称/职责共用已有控件，不复制整个大型文件。头像保持API允许，首期草案UI无新增头像操作。
- [ ] `CreateAgentFooter({mode="bound"})` 草案用专用保存/保存中label，按钮disabled须包含creating；普通create/squad/discard标签不变。
- [ ] `useCreateAgentSubmit` 只有bound且无runtime时return；draft调用Task4 builder，跳过addSquadMember，成功解析后cacheAgentResponse→清本槽→invalidate列表→replace agentDetail；bound原onCreated/done/squad流程保持。错误不清理草稿、不反复POST。
- [ ] `useManualDraftSync` 与 `clearManualDraftForOwner` 各加同名mode参数传Task4 owner函数。草案恢复只采用安全字段：从EMPTY_AGENT_DRAFT起复制name/description/instructions/avatarUrl，其余runtime/model/Skill/targets均为空/默认private；存储也只写该安全配置。恢复完成再允许save，切换模式须使用不同store owner并重新初始化恢复状态，不让同一mounted组件沿用上次restored标志。
- [ ] 六locale在 `creation_studio.unbound_draft` 下加入同样三个键，具体文案：

| locale | entry | save | saving |
| --- | --- | --- | --- |
| en | Configure first, save a draft | Save draft | Saving draft… |
| fr | Configurer d’abord, enregistrer un brouillon | Enregistrer le brouillon | Enregistrement… |
| ja | 先に設定して下書きを保存 | 下書きを保存 | 保存中… |
| ko | 먼저 설정하고 초안 저장 | 초안 저장 | 저장 중… |
| zh-Hans | 先配置，保存草案 | 保存草案 | 正在保存… |
| zh-Hant | 先設定，儲存草案 | 儲存草案 | 正在儲存… |

  保存后沿用Agent详情未绑定提示，不新增多余介绍段落。文案修改前读 `apps/docs/content/docs/developers/conventions.mdx` / `.zh.mdx`、Button/Dialog组件契约；这里不新增模态框或视觉伴侣服务。
- [ ] 运行Views全量、类型/限定lint、六locale parity，Web/Desktop类型。读取actual commands输出，不以旧6685项冒称新代码通过；新增测试总数按实际记录。
  **Expected:** 新保存/错误/恢复/槽隔离全部通过，普通bound/duplicate/Builder/旧弹窗回归不变；Web/Desktop routes已指向同一manual组件无需增加路由。
- [ ] 本地提交 `feat(views): allow saving unbound Agent configuration drafts`，实际触达locale和旁测必须同批，旧create dialog不纳入改造。

## Task 6：跨层验收入口与交付记录

**Files:** Create `e2e/agent-draft.spec.ts`；更新 `docs/superpowers/plans/2026-11-27-progress-and-remaining-work.md` 的Task4及计划本身执行checkbox。既有 `e2e/fixtures.ts` 优先复用，不默认扩展DB直插工具。

### RED→GREEN：专用集成场景

- [ ] E2E文件显式授权开关，先写用例并仅在批准新环境后运行；旧部署缺草案保存支持应失败。初始用例内容：

```ts
import { test, expect } from "@playwright/test";
import { TestApiClient } from "./fixtures";

test("unbound Agent draft saves without execution side effects", async ({ page }) => {
  test.skip(process.env.MULTICA_RUN_AGENT_DRAFT_ACCEPTANCE !== "1", "Requires separate isolated Agent draft acceptance authorization");
  const base = process.env.NEXT_PUBLIC_API_URL;
  expect(base).toBeTruthy();
  const api = new TestApiClient();
  const run = crypto.randomUUID();
  let userId: string | undefined;
  let workspaceId: string | undefined;
  const failures: unknown[] = [];
  const attempt = async (action: () => Promise<unknown>) => {
    try { await action(); } catch (error) { failures.push(error); }
  };
  try {
    const auth = await api.loginNewReviewAccount(`e2e-review-${run}@multica.ai`, "Agent Draft Acceptance");
    userId = auth.user.id;
    const ws = await api.createReviewWorkspace("Isolated Agent Draft Acceptance", `e2e-review-${run}`);
    workspaceId = ws.id;
    await api.markUserOnboarded();
    await page.addInitScript(token => {
      localStorage.setItem("multica_token", token);
      localStorage.setItem("multica:chat:isOpen", "false");
    }, api.getToken()!);
    await page.goto(`/${ws.slug}/agents/new`);
    await page.getByRole("button", { name: "Configure first, save a draft", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${ws.slug}/agents/new/manual\\?mode=draft$`));
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(`Draft Engineer ${run}`);
    const saved = page.waitForResponse(r => new URL(r.url()).pathname === "/api/agents" && r.request().method() === "POST");
    await page.getByRole("button", { name: "Save draft", exact: true }).click();
    const response = await saved;
    expect(response.status()).toBe(201);
    const agent = await response.json();
    expect(agent).toMatchObject({ runtime_id: "", runtime_bound: false, status: "offline", owner_id: userId });
    await expect(page).toHaveURL(new RegExp(`/${ws.slug}/agents/${agent.id}$`));
    const headers = { Authorization: `Bearer ${api.getToken()}`, "X-Workspace-ID": ws.id };
    const runtimes = await page.request.get(`${base}/api/runtimes?workspace_id=${ws.id}`, { headers });
    expect(runtimes.ok()).toBeTruthy();
    expect(await runtimes.json()).toEqual([]);
    const read = await page.request.get(`${base}/api/agents/${agent.id}`, { headers });
    expect(read.ok()).toBeTruthy();
    expect((await read.json()).skills).toEqual([]);
    const session = await page.request.post(`${base}/api/chat/sessions`, { headers, data: { agent_id: agent.id, title: "Blocked draft send" } });
    expect(session.ok()).toBeTruthy();
    const chat = await session.json();
    const blocked = await page.request.post(`${base}/api/chat/sessions/${chat.id}/messages`, { headers, data: { content: "Must not execute" } });
    expect(blocked.status()).toBe(409);
    expect(await blocked.json()).toMatchObject({ reason_code: "agent_runtime_required" });
  } finally {
    await attempt(() => page.close());
    if (workspaceId) await attempt(() => api.cleanupReviewWorkspace());
    if (userId) {
      const createdUserId = userId;
      await attempt(() => api.deleteIsolatedReviewAccount(createdUserId));
    }
    if (failures.length) throw new AggregateError(failures, "Agent draft acceptance cleanup failed");
  }
});
```

- [ ] 以实际page名称/既有文本字段契约核对label，不用force click或降低断言。handler/service矩阵负责task/message/Builder/绑定写入计数；E2E补专用空间前后只读DB计数与API对应结果，不能只看409宣称零副作用。若缺专用权限，保持未验证。
- [ ] 新增独立用例覆盖普通有效runtime绑定动作不派发、旧服务草案请求失败保留表单；runtime使用测试创建且无真实Daemon，不借用Mika。绑定无权/跨workspace矩阵以Task3集成层为canonical，不重复全部排列到浏览器层。
- [ ] 无需写入的数据验证命令：`pnpm exec playwright test e2e/agent-draft.spec.ts --list`。
  **Expected:** 可收集新用例，无服务启动/fixture执行；记录“仅收集”，不计为真实验收通过。严格定向tsc检查包含spec/fixtures/import链。
- [ ] 获准真实执行才使用 `make env-exec ARGS='agent-draft-20261202 -- env MULTICA_RUN_AGENT_DRAFT_ACCEPTANCE=1 pnpm exec playwright test e2e/agent-draft.spec.ts --reporter=line,json'`。该flag只在环境清理后的测试子进程设置，不写入原env或用户配置。执行前确认环境提供的API/Web地址指向获准端口和新实现commit，数据库归属一致；地址缺失/不一致即停止，不自动启动/切换服务。
  **Expected:** 新场景全部通过、无skip/非预期重试；本轮创建的身份/空间/Agent/task/消息清理复查0，非本轮对象保持。若未获准，明确Task6真实验收pending，不伪造绿灯。

### 宽门禁与交付

- [ ] 实际代码实施结束，顺序跑Core/Views/UI/Desktop全量，shared/Web/Desktop类型、lint；Go全量只在批准的独立环境串行及CLI guard下运行。测试文件增量/失败/skip全部写报告，旧数字仅作基线。
- [ ] 形成实际差异包，调用一轮独立代码审查；覆盖草案请求矩阵、权限/绑定锁、执行入口、历史retry、旧客户端和cache/store串扰。纯代码review不能冒称真实DB/模型验收。
- [ ] 严重/重要发现先RED→GREEN修复，再全套件；次要延后明确记录。不强推、不跳hook，不自动部署或删除实施worktree/证据。
- [ ] 按真实完成程度更新Task4：保存功能代码、验证、部署、试点Agent配置、Skill审核/发布/绑定必须各自分项；当前项目职责草案不等于试点Agent已建。旧SQL/真实渠道/Git/广告/业务恢复/桌面打包不关闭。
- [ ] 本地提交 `test(agent): cover unbound draft save and execution refusal`；只包含E2E/必要fixture增量及实际计划更新，不捎带已有本机配置/密钥/备份/产物。

## 后续落地批次与放行门槛

按B1/B2/B3补验证，满足门禁后才进入B4；B5是业务子阶段，不与平台代码放行混在一起。可以并行做只读材料准备，任何实际服务/数据库/模型操作都先满足该行授权。B1/B2与B3离线等价改造均分别获准完成；B3实际桌面/补依赖覆盖与B4/B5未取得执行范围，不重复已通过场景来替代剩余门禁。

| 顺序/优先级 | 可交付结果 | 执行角色与批准方 | 前置依赖/授权 | 通过标准与失败处理 |
| --- | --- | --- | --- | --- |
| B1 / P1 绑定不执行（已完成） | 单个绑定接口E2E 1/1通过 | 执行助手；用户已批准 | 本轮新API/Web、fresh进程/DB proof、仅一个新空间内无Daemon runtime fixture | 绑定成功且职责/Skill配置保留，任务/消息/Builder数不变；10表清理0，新进程停止，原服务保持 |
| B2 / P1 异常setup清理（已完成） | 三个响应边界故障3/3通过 | 执行助手；用户已批准 | 同一专用新库，实例HTTP依赖只注入精确邮箱/slug一次 | 上游真实写入、原错误可见、精确身份恢复、逐场景和最终10表清理0；不称真实停服保证 |
| B3 / P0 发布门禁收敛（离线部分完成） | Go无失败/117skip已分类；Desktop全量791通过 | 执行助手；用户已批准两处测试无提权等价改造 | 实际桌面/未覆盖依赖条件仍待独立决策，角色权限未改 | 不把skip当passed，不因离线全量通过自动正式放行；补验或接受范围后再做桌面/发布 |
| B4 / P0 受控上线 | 指定业务环境版本与回退证据 | 发布执行者；环境负责人/用户批准 | B1–B3结论、全分支差异范围、具体端口/目标库/备份身份/维护窗口及回退版本 | 只切换批准API/Web；版本、CSS、基础保存/拒绝复查正确；失败按回退方案切回，不删未绑定Agent/历史 |
| B5 / P1 数据工程岗位试点 | 独立岗位Agent与受审Skill版本 | 产品/岗位负责人dev；用户批准创建/发布/绑定/模型预算 | B4可用；原planned项目职责确认，Skill补审及固定发布版本 | 无runtime岗位草案可先建但仍私有且不可执行；固定Skill绑定/真实运行另批，不复用测试fixture或改Mika |

### B1：已完成绑定验收与执行清单

**12/03 实际结果：**用户追加批准本轮独立服务启动、单个无Daemon runtime fixture写入及精确清理；已有场景 `binding a saved draft to an unconnected test runtime creates no run` 1/1通过，0失败/跳过/重试（1.6秒）。只通过正常Agent PUT接口绑定，未点击页面绑定控件、未发送聊天或claim，不是实际执行器/模型验收。

- 当前工作树头 `b4a71531e` 的产品目录与已验生产源码 `6d9e06ac6` 无差异，复用原固定API二进制与Next生产BUILD_ID `LIbFasXAPdl28ei0CCcZ9`；不重复构建或迁移，不编辑env/Next配置。本轮API31727、Web launcher31756启动前确认18300/13300空闲；白名单环境不带真实邮件/模型/云/渠道密钥。
- fresh证明重新观察health PID/commit/start、实际二进制及cwd、API TCP客户端端口与Postgres同实例会话client_port/datname/usename；Web监听属于本轮launcher且代理同一API。前轮proof未复用，本轮进程停止后该proof也不可再次使用。
- 本用例创建私有未绑定草案，再在本轮新空间创建唯一owned runtime fixture，daemon_id=NULL。PUT绑定成功，runtime_bound=true、职责原样、skills=[]；绑定前后Agent/runtime/任务/消息/系统Builder/会话/Skill绑定计数完全一致。测试runtime的online字段仅为fixture声明，不证明CLI或模型可用，不能借作业务runtime方案。
- finally正常删除本轮空间及精确账号/验证码；最终只读10表用户/空间/成员/Agent/runtime/Skill绑定/任务/会话/消息/验证码全0，schema保留。仅停止新API31727/Web launcher31756并释放18300/13300；原API22374/18257、Web35784/13178及Daemon29531/20221复查保持。
- 证据在本计划目录：`b1-preflight.json`、`b1-service-observation.json`、`b1-binding-results.json`、`b1-binding-run.log`、`b1-cleanup.json`。没有产品源码改动、没有额外创建runtime、没有推送或业务部署。下一步B2故障注入/清理验证和B3发布门禁仍独立待批准。

以下勾选对应本轮已执行事实，不能用来自动授权后续重复服务或写入操作。

**涉及既有文件：** `e2e/agent-draft.spec.ts`（已有独立绑定场景）、`e2e/fixtures.ts`（仅复用已存在的 `seedRuntime` 测试方法）、当前计划。没有新产品接口或表。

- [x] 用户显式批准“重启隔离API/Web + 一个新测试空间的无Daemon runtime fixture + 精确清理”。基础验收的授权不覆盖此项。
- [x] 确认现有主/隔离源码干净；原测试库存在，不初始化、不迁移。重新选择空闲端口，重建或使用准确已构建版本并核验；旧18300/13300进程已经停止，不能继续使用上一轮proof。
- [x] 重新观察API监听PID、cwd和TCP数据库客户端端口，与同实例Postgres会话client_port/datname/usename匹配；新Web代理指向同API。生成10分钟内新鲜脱敏proof，只在本计划产物目录保存。
- [x] 将已批准的 `DATABASE_URL`、`NEXT_PUBLIC_API_URL`、`PLAYWRIGHT_BASE_URL`、`MULTICA_AGENT_DRAFT_ACCEPTANCE_COMMIT`、`MULTICA_AGENT_DRAFT_SERVICE_PROOF` 注入该测试子进程；不写主env、不复用业务认证。以上缺失或不匹配由测试前置检查停止。
- [x] 从隔离工作树根目录执行以下定向命令，仅在前述批准后设置两个flag：

```sh
env MULTICA_RUN_AGENT_DRAFT_ACCEPTANCE=1 MULTICA_AGENT_DRAFT_BINDING_FIXTURES=1 pnpm exec playwright test e2e/agent-draft.spec.ts --config=playwright.config.ts --project=chromium --grep 'binding a saved draft' --reporter=line,json
```

  **Expected:** 仅1项绑定场景passed，0失败/跳过/非预期重试。该runtime由测试fixture插入、daemon_id=NULL，绑定走正常PUT Agent接口；不调用发送、claim或模型。fixture不是可在业务空间使用的“标准离线执行器”。
- [x] 按现有finally核验本轮账号/验证码/空间/Agent/runtime/任务/消息精确清理0；停止本轮进程并复查空闲端口和原服务PID不变。失败不能跨空间宽泛清理；记录实际失败及残留，不直接重试整批写入。

### B2：已完成三个setup响应故障与清理验收

- [x] 用户独立批准隔离服务启动、限定HTTP边界注入和测试账号/验证码/空间精确清理；不创建runtime、不改真实邮件或业务网络、不启动Daemon/Electron、模型或部署业务版本。
- [x] `TestApiClient` 增加可选实例请求依赖，默认无参构造仍调用原fetch；登录及鉴权请求通过该依赖，新故障只匹配批准API origin、POST路径、唯一email/slug一次，不替换全局fetch。真正上游返回成功并完成读取后，验证码场景模拟503，其余两个用errored ReadableStream模拟响应体读取中断；不执行真实断网/停服。
- [x] `setup send-code failure is surfaced and exact fixtures are cleaned`：上游200实际生成验证码，再503；清理前用户/验证码/空间/成员数0/1/0/0，账号ID未返回，恢复后仅清本轮验证码。
- [x] `setup verify-code failure is surfaced and exact fixtures are cleaned`：上游200实际创建账号，再响应体失败；清理前1/1/0/0，调用者未得到userId/token，恢复精确新账号并清账号/验证码，不伪造token或重新登录。
- [x] `setup workspace failure is surfaced and exact fixtures are cleaned`：上游201实际创建空间/唯一owner成员，再响应体失败；清理前1/0/1/1，调用者有原登录token但没有workspaceId，恢复精确ID后走正常API删空间，清本轮账号。
- [x] 三场景全部断言注入一次、原始错误实际抛出、预期上游状态和写入计数；任何其他错误继续聚合失败。恢复的ID有明确断言，逐场景9字段清理全0并记录前后附件。无注入正常setup必须失败：临时省略request接入后3条真实RED、恢复后3/3通过。首次toBe(expect.any)测试误用2通过1失败已修为toEqual，原失败保留，不削弱业务断言。
- [x] 当前head `afdb80654` 的产品源码与已构建 `6d9e06ac6` 无差异，复用固定Go二进制/生产Next，启动API91798、Web launcher91816，仅18300/13300空闲端口；fresh PID/cwd/数据库TCP客户端端口匹配Postgres同库会话，新Web属于launcher并代理同API，原proof不复用。
- [x] 最终获准三场景3/3通过、0失败/skip/重试（1.8秒），12项纯安全规则通过，严格E2E类型通过；整个E2E静态收集42文件103项通过，但未实际执行整套/绑定/其他业务场景。独立限定审查没有确认Important，局限为响应边界模拟而非数据库或服务持续不可用时的自动恢复保证。
- [x] 最终专用库10表全0，schema保留；只停止本轮API91798/Web launcher91816并释放端口，原API22374/18257、Web35784/13178、Daemon29531/20221保持。没有产品源码/env/Next配置修改。证据：`b2-final-results.json`、`b2-case-evidence.json`、`b2-cleanup.json`、`b2-no-injection-red.json`、`b2-final-types.log`、`b2-all-e2e-collection.log`，都在本计划产物目录。

### B3：无提权离线改造已完成，实际客户端与依赖覆盖待决定

- [x] 12/04用户批准仅两处测试及必要回归/计划等价改造、专用库临时schema/fixture及精确清理、临时Git仓库创建清理。不执行GRANT或git config，不改业务源码/迁移，不启动Electron/Daemon/模型或部署。
- [x] `server/cmd/migrate/migrate_issue_properties_bigm_index_test.go` 的统计查询改为 `pg_catalog.pg_stats` 按schema/relation计数。先在获准库读取视图定义确认底层来自pg_statistic及列可见性过滤，在事务内建立owned普通表/表达式索引，ANALYZE前0、后表2/索引1且回滚。新增 `TestStatisticsRowCountTracksOwnedTableAndExpressionIndex` 精确行数及不存在关系0回归；旧helper与原迁移测试实际权限RED，改后GREEN。原446/447真实SQL、迁移版本、索引存在/有效性、回退和估计改善断言保留。
- [x] 该统计等价性限于本测试owned、无RLS普通表及表达式索引，可见统计不要求读取其它关系。测试角色对pg_statistic的SELECT权限仍false，未GRANT。真实pg_bigm扩展不提供，特定opclass/规划器测试仍skip；新增btree表达式统计回归不代替真实扩展规划器行为。
- [x] `apps/desktop/scripts/package.test.mjs` 删除三个git config调用；临时仓库用局部环境作者/提交者及临时配置项提供身份/签名选择，系统和global配置读取隔离。新增源码禁止配置写入回归先定向RED（不执行旧配置调用）；真实提交作者和未落盘user/commit配置检查通过，原tag/semver/nonsemver/describe断言保留。
- [x] 独立静态审查指出环境整体继承仍可能带入GIT_TEMPLATE_DIR/GIT_CONFIG_PARAMETERS与hooks设置。用无害模板标记实际复现RED后，改fixture子进程环境白名单并 `git init --template=` 初始化空模板；不继承外部Git目标/参数、不执行未知hook。只用于新测试仓库，不修改项目hooks或跳过交付提交hooks。最终Desktop68文件/791项完整通过，0排除/失败/skip；类型及改动文件lint通过。
- [x] 最新Go完整串行退出0，20077通过测试事件、0失败、117skip；build/vet通过。skip分类为：103缺REDIS_TEST_URL、2缺pg_bigm、2独立schema授权开关未启用、10平台/子进程helper/已知编码局限/可选实时GitHub集成条件。逐项名称与原因存 `b3-go-summary.json`、`b3-skip-reasons.json`；这不是117项验证通过，不连接现有Redis或安装依赖补造覆盖，不能宣称所有平台/可选功能无缺口。
- [x] Go测试无scratch schema残留、workspace/成员/Agent/runtime/任务/会话/消息均0；精确清理6个套件残留账号后用户0，保留测试schema。临时Git仓库由测试afterEach精确删除，不宽泛删历史目录。先前runtime-config-loader测试临时文件不清理的历史边界保留。本轮无API/Web/Electron/Daemon启动，主工作树不改。
- [x] 证据：`b3-stats-equivalence.json`、`b3-statistics-red.jsonl`、`b3-statistics-green.jsonl`、`b3-git-config-red.log`、`b3-git-template-red.log`、`b3-desktop-final.log`、`b3-go-full.jsonl`、`b3-skip-reasons.json`、`b3-db-cleanup.json`，均保留在本计划产物目录，旧权限错误/偶发超时日志也保留。
- [ ] 用户决定是否补验证上述Redis/扩展/平台/opt-in条件或明确接受该部署范围的未覆盖边界；两处离线错误已关闭但不直接全局正式放行。
- [ ] 实际Desktop验证仍需独立批准Electron/窗口/隔离用户配置及Daemon禁启动范围；验证共享manual?mode=draft页面、标签切换恢复、保存详情/错误保留，不读写现有用户配置。当前791项完整离线通过不替代该步骤。
- [ ] B4仍先取得具体业务环境、备份/回退身份及服务切换授权；不以本次测试修复默认上线或创建岗位Agent。

### B3 桌面编译增量与实机阻塞（12/04）

- [x] 在 `bb8c1adfd` 累计源码上直接执行 `pnpm --filter @multica/desktop exec electron-vite build`，退出0。仅编译main/preload/renderer，不执行带bundle-cli的build/dev/package入口，也不启动Electron/Daemon。`out/main/index.js`、`out/preload/index.js`、`out/renderer/index.html` 非空；实际renderer入口含manual草案路由/保存标签，space-y-8/sticky/flex-wrap CSS存在。初始产物检查猜测同名split chunk导致断言失败，查实际资产后确认在entry bundle，不改源码或重新构建掩盖检查错误。
- [x] 保留2条CSS优化警告：`::highlight(multica-find)` 与 `::highlight(multica-find-active)` 未被优化器识别；未改选择器，不冒称实机视觉验证。证据：本计划目录 `desktop-compile-only-20261204.log`、`.exit`、`.json`。产物在隔离worktree，原源码/env/用户配置不变，本轮未访问数据库或启动服务。
- [ ] 实际Electron启动前必须落实独立隔离方案。源码确认：开发态DESKTOP_APP_SUFFIX仅隔离app userData；desktop_prefs.json、desktop.json和daemon profiles仍使用系统homedir下.multica，默认autoStart=true；setupDaemonManager还无条件bootstrap CLI，可能执行version/下载并读取PATH；main会注册multica协议，dev.mjs先bundle CLI及修改Electron.app。仅suffix、autoStart=false、不登录都不足以保证无CLI/下载/协议注册或用户文件副作用。
- [ ] 下一步由用户决定是否批准专用验收隔离入口的设计/最小实现与回归，或提供独立OS用户/沙箱环境。若改代码，需先列明确风险及复杂度：验收开关默认关闭，仅显式验收模式禁CLI探测/下载、Daemon生命周期和协议注册，所有配置/存储指向独立目录、API/WS显式限定；普通启动合同不得变化，RED→GREEN验证后再申请实际窗口/测试账号写入清理范围。当前尚未批准该产品/平台行为改造，不启动Electron或以临时shim绕过。
- [ ] 117个依赖/平台skip的补验或接受范围仍待用户决定；桌面编译通过不解除该门禁，也不自动批准B4业务部署。

### 已交付的桌面集中隔离入口（12/04，离线验证完成）

用户已确认最小设计并批准实现/离线回归，真实窗口/服务/数据操作仍另批。选择主进程集中策略而非只改autoStart或替换真实CLI；不重构Daemon管理器，不新增运行能力。新增 `apps/desktop/src/main/desktop-acceptance.ts` 集中严格环境解析及独立存储/会话限制；新增 `desktop-acceptance-ipc.ts` 注册无副作用的Daemon/Updater/目录IPC替代合同；仅定向改 `src/main/index.ts` 的启动、协议、窗口session与shell/通知边界，普通分支原样。

- [x] 策略RED→GREEN：只有 `MULTICA_DESKTOP_ACCEPTANCE=1` 启用（缺省/0禁用），非法值/缺根目录/非本工作树专用目录/链接目录/非loopback端点拒绝，不回落生产配置；根目录须显式预先存在于worktree `.multica/desktop-acceptance/run-*`。API/WS/app环境变量为 `MULTICA_DESKTOP_ACCEPTANCE_API_URL`、`MULTICA_DESKTOP_ACCEPTANCE_WS_URL`、`MULTICA_DESKTOP_ACCEPTANCE_APP_URL`，全部必填，HTTP/WS显式port，WS必须匹配API host/port及/ws。入口只在主进程解析，不从renderer授权。
- [x] 启动及IPC RED→GREEN：验收先设置独立userData/sessionData/log/crash/home/appData/temp/download路径，使用显式runtime config并由preload同步传递；不fixPath/注册协议/消费外部deep link/调用Daemon或Updater setup，不注册真实目录选择。预加载获得诚实stopped/未探测状态，主动生命周期和prefs写操作明确拒绝；sync-token/clear-token/auto-start仅无副作用完成、不生成PAT、不写profile。shell/下载/通知/徽章/上下文菜单禁用，会话只允许显式本地API/WS/app与自身renderer资源，不用虚构runtime或CLI shim。
- [x] 新回归3文件/36项覆盖策略、IPC、真实main模块mock启动与默认普通分支；首次策略15项失败/IPC12项失败/存储2项失败/main2项失败证明缺口。追加issue第二窗口打开外部URL遗漏及存储末尾链接导致部分app路径先变两个RED后修复：所有窗口限制一致、存储完整检查后才设置app路径。真实服务未调用，测试根目录只在本worktree内并精确清理。
- [x] 最终完整Desktop71文件/827项通过，0失败/跳过/排除，node/renderer类型及改动6源码/测试文件eslint通过；直接electron-vite构建main/preload/renderer退出0，既有2条highlight CSS优化警告保留。限定独立审查无确认Critical/Important，未独立复跑；不冒称全平台/OS沙箱或Electron实机验证。
- [x] 证据在本计划产物目录：`desktop-isolation-policy-red.log`、`desktop-isolation-ipc-red.log`、`desktop-isolation-startup-red.log`、`desktop-isolation-issue-red.log`、`desktop-isolation-storage-link-red.log`、`desktop-isolation-final-full.log`、`desktop-isolation-delivery-types.log`、`desktop-isolation-delivery-lint.log`、`desktop-isolation-build.log`。代码只在现有main做定向接线，不改原Daemon内部或共享Views，正常启动合同保持，未启动Electron/API/Web/Daemon、未读写业务数据库/现有用户配置、未调用模型。
- [ ] 实际窗口/测试账号数据/服务启动仍另批。本入口是可信源码下窄范围应用隔离，不是OS级沙箱；API服务归属证明、独立根目录准备/精确清理、无存储链接、固定源码构建及进程核验都要在下一批重新执行，旧Web/API构建不能作为新增Desktop main功能的实际运行证据。117个Go skip覆盖/接受范围及B4/B5仍待决定。

### 12/07 实际Desktop草案验收（已完成限定范围）

- [x] 用户追加授权在既有worktree和专用新库构建/启动新API/Web、验收模式Electron、唯一测试账号/空间/草案写入及精确清理；不创建runtime、不启动CLI/Daemon、模型、切业务服务或推送。源码固定 `c9ee052a8364d998b3e6ceac7b037e6512491345`，本轮只增加已有spec中的独立flag桌面场景，不改产品代码。
- [x] API/Web/Desktop重新构建通过。API54095与Web launcher54122仅使用事先空闲18300/13300；真实API health PID/commit/cwd、TCP客户端端口与Postgres同实例会话client_port/库名/账号对应，新Web代理同PID，形成fresh证明。Next独立产物 `.next/desktop-live-20261207`，自动改动2类型路径文件已精确恢复。
- [x] 真实Electron启动参数明确现有可执行文件及当前main产物，验收开关1、独立run根、API/WS/app端点；app.getName和8项getPath实际均为预期独立根路径，preload真实IPC为显式本地配置、stopped、CLI未安装/未探测、自动起停false且start明确拒绝。未注册普通生命周期/协议或生成PAT/runtime。已有desktop.json/desktop_prefs.json只读摘要前后相同，不输出内容。
- [x] 真实UI从侧栏Agents→New agent→草案入口，填写三安全字段；新建标签切走再点击原稳定tab ID/label切回，名称/说明/职责完整恢复。保存实际POST201且请求白名单/私有意图，详情未绑定提示可见、正常GET验证offline/runtime空/配置保留；数据库只有普通Agent+1，任务/Builder/runtime/绑定/会话/消息0。
- [x] 再起草案模拟旧服务HTTP400拒绝，POST仅1次，错误可见、输入完整/按钮可保存，数据库快照不变；不重复POST到实际后端、不发送聊天。最终单场景1/1通过（6.3秒）、0skip/自动重试。pageerror监听注册后的测试交互与reload区间0，不声称首次domcontentloaded前全部启动错误已捕获。
- [x] 首轮及诊断失败均保留：相对href假设不符真实分享app绝对链接、重复启动时旧测试账号初始化401与注入新token竞态、tab motion/context包装不符合直接父层/子button假设、详情面包屑与侧栏同href歧义。按实际DOM/认证GET200校验改精准侧栏data属性、稳定tab框架和条件等待，不first/force/增加超时/降低保存断言；每轮finally关闭Electron并精确清理身份。
- [x] Electron最后PID已确认退出；最终专用库用户/空间/成员/Agent/runtime/Skill绑定/任务/会话/消息/验证码10表0，schema保留。仅停新API54095/Web launcher54122，18300/13300释放；唯一run-live根精确删除（含测试token），原服务及两配置摘要保持。独立root/proof已结束，不得复用为新执行授权。
- [x] 真实用例严格类型检查/12纯安全规则通过，整套E2E42文件104项只静态收集（实际仅本轮1个Desktop场景）。限定审阅无确证P0/P1；P2延后：pageerror监听晚于首次domcontentloaded，已在本节限制零错误声明范围。编译2条既有highlight CSS优化警告保留，未运行Desktop打包/全平台/真实模型验收。
- [x] 证据在本计划目录：`desktop-live-preflight.json`、`desktop-live-service-observation.json`、`desktop-live-first.log`、`desktop-live-diagnostic.json`、`desktop-live-verified.json`、`desktop-live-case-evidence.json`、`desktop-live-cleanup.json`、`desktop-live-final-types.log`、`desktop-live-all-collection.log`。整体B4发布、117个未覆盖条件和岗位业务创建/Skill/模型范围仍待独立决定，不能因本场景绿灯默认上线。

### B4：上线与回退清单

- [ ] 用户/环境负责人批准目标环境、API/Web端口和数据库身份、具体源码commit、旧版本回退路径、维护窗口及是否允许任何既有Daemon变化；默认Daemon不变。
- [ ] 只读核验目标库schema兼容，无新迁移。备份身份/完整性按既有备份流程核验；备份不是恢复执行授权，也不默认创建/覆盖业务库。
- [ ] 核验正常Git源码构建、生产CSS类与Web/API版本一致；只切换批准服务，复查保存未绑定、正常绑定创建兼容和未绑定执行拒绝。历史任务/Skill/Mika不改。
- [ ] 失败时先记录当前版本/PID与错误，按获批的旧API/Web版本恢复服务；保留新建草案、NULL runtime和历史queued/retrychild。禁止用数据删除、批量解绑/假绑定或hard reset作为回退手段。
- [ ] 只有上述复查及门禁通过才标“部署完成”；模型、岗位试点和Skill发布仍分别批准。

### B5：与岗位试点计划的衔接

- [ ] 复用已有planned项目 `e3bd3e06-6623-4ed6-9b1b-f94e9b3c5982` 与负责人dev，确认职责和只读边界；不再创建重复项目。
- [ ] 上线后另行批准业务空间正常API创建私有无runtime岗位Agent；只保存名称/说明/职责，不自动继承执行参数、不用测试库runtime或Mika。
- [ ] 按总进展Task4补审 `bigdata-engineering-expert` 授权/覆写回滚/隐私/缺失子技能与业务验收，再单独批准发布不可变版本；平台E2E通过不是该Skill业务验收。
- [ ] 固定Skill版本绑定、可用runtime/认证、真实数据/模型调用和预算各自确认。未满足时岗位Agent保持不可执行；保留执行来源、结果、人审及回退证据。

## 2. 依赖、覆盖与完成合同

顺序：Task1→Task2→Task3，Task4可在后端接口约定固定后并行编写但提交依赖Task2；Task5依赖Task4，Task6依赖全部。允许Task1纯helper中间提交，但不能称产品草案创建可用。每个提交验证准确累计快照，不让后续未提交代码掩盖依赖缺口。

| 规格章节 | 负责任务 |
| --- | --- |
| 1–3 目标/已有模型/显式意图 | Task1–2；全局授权门槛 |
| 4 请求空值/错误/安全配置/事务副作用 | Task1–2 |
| 5 Core创建响应/旧服务/共享页面/存储 | Task4–5 |
| 6 新触发门禁/历史恢复例外 | Task3及Task6 |
| 7 绑定/非目标 | Task3回归、Task6；不改试点现有对象 |
| 8 可验证矩阵 | 每任务RED/GREEN与Task6宽门禁 |
| 9 交付/回退 | 本节与Task6 |

完成合同：用户批准实施方式；所有实际实施任务的命名测试存在并运行，完整门禁有退出码与失败/skip记录；请求与响应兼容、执行副作用及历史恢复已验证；实际授权范围未扩展；准确提交范围已核验。没有数据库/E2E授权时，仅能称相关离线工作完成，不能将整功能发布或试点配置标绿。

回退代码入口时保留已保存未绑定Agent和历史，无迁移/删除/假绑定操作。后续新绑定不能伪造为已执行；已有历史queued恢复仍受原claim合同约束。实施结束前不按“所有Agent都无排队记录”改写历史测试。

## 3. 本轮计划审阅检查

- [x] 规格覆盖与上表逐项对应；固定新接口和mode参数从owner到sync/submit/UI一致，历史retry没有被误改为禁止所有队列记录。
- [x] 命令前置门槛明确要求获准独立环境和schema；未提供时停止，不回落默认数据库。实际授权尚未取得，本轮未建立或连接测试库。
- [x] 已核对现有文件/函数、六语言路径、文档元数据/引用和无占位检查；本轮仅新增计划文档，没有业务源码、数据库或服务变更。
- [x] 用户选择实施方式后再执行本计划；部署、真实模型、试点配置和数据库测试仍有各自授权边界。

自检裁决：`save_as_draft` 的非布尔输入错误码确定为 `agent_draft_invalid_intent`，其HTTP状态400满足规格；草案执行字段空值按JSON类型判断，错误类型不自动清洗。现有创建测试的 `{id}` 简化返回不满足新增有限解析，计划要求更新成功fixture为完整合法响应而保留原业务断言。Chat会话创建现有入口允许无runtime；发送由独立门禁拒绝，E2E不把创建空会话误称任务执行。生产工具类扫描与运行端点必须分开核验，不复用前轮ignored快照构建经验错误。
