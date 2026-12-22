---
task_id: multica-team-suggestion-integration-20261221
stage: execution-plan
author: 主协调员
date: 2026-12-21
run_mode: manual
---

# 团队建议服务与编辑接入 Implementation Plan

> **For agentic workers:** 按已确定串行方式在会话执行，先失败回归后最小实现。本计划承接已批准辅助建队设计和B1，不重新开发Agent草案。不自动提交、部署、运行真实模型或数据库测试。

**Goal:** 让管理员/负责人在原建队入口输入要求，取得可编辑模板建议，选择已有Agent/人类成员后明确应用到人工建队表单。

**Architecture:** 增加只读授权候选/模板建议端点，Core严格解析，原建队弹窗的辅助子面板与手工表单并存。仅在用户明确应用时替换手工选择，实际创建仍是原人工动作，不冒称原接口已具备新批次原子性。

**Tech Stack:** Go、pgx既有查询、TypeScript/Zod、React、TanStack Query、Vitest。

**Base:** `.multica/worktrees/assisted-team-20261221` 从已交付草案分支e9514a379派生，B1的31定向/2521完整Core回归已通过。

## 范围与裁决

- 本次交付无模型模板建议和UI，不假装自由文本AI生成已实现。模型建议需要独立执行载体和权限，仍未实现/调用。
- 前端建议应用仅支持当前可用已有Agent和人类；新Agent配置可编辑并显示需要独立创建/绑定，不能在批次事务未实现前悄悄串行建Agent并报整体成功。
- 用户明确应用到手工表单后，最终创建沿用原接口，保留原逐成员错误反馈。本计划不称此过程为新原子批次；C阶段另外实现收据/事务。
- 无DB写入授权，本次新增HTTP读取代码仅编译验证；授权策略/模板纯文件测试不进入handler的TestMain，真实HTTP权限验收另列。
- 原项目、Mika、Runtime、Skill和业务服务不变。使用已有依赖，不联网安装。

## Task 1：纯策略与模板契约

**Files:** Create `server/internal/handler/squad_construction_template.go` 和 `squad_construction_template_test.go`。

- [x] 写失败测试，admin/owner可建议、member仅对应项目/团队负责人可建议，空身份和伪scope拒绝；输入限制、未知模板、无执行资源的输出结构测试：

```go
func TestSquadConstructionPolicy(t *testing.T) {
 for _, tc := range []struct{ role,actor,kind,owner string;want bool }{
  {"admin","u","workspace","",true}, {"owner","u","workspace","",true},
  {"member","u","project","u",true}, {"member","u","squad","u",true},
  {"member","u","project","other",false}, {"member","u","workspace","",false},
  {"member","","project","",false}, {"member","u","unknown","u",false},
 } { if got:=canSuggestSquadConstruction(tc.role,tc.actor,tc.kind,tc.owner);got!=tc.want{t.Fatalf("policy %v",tc)} }
}
```

- [x] `go -C server test internal/handler/squad_construction_template_test.go -count=1`，Expected: 缺helper编译失败，不访问DB。
- [x] 纯策略具体逻辑：

```go
func canSuggestSquadConstruction(role, actorID, kind, ownerID string) bool {
 if actorID=="" {return false}
 if kind!="workspace"&&kind!="project"&&kind!="squad" {return false}
 if role=="owner"||role=="admin" {return true}
 return (kind=="project"||kind=="squad") && actorID==ownerID
}
```

- [x] 建议输入固定为scope(kind/id)、name、objective、constraints、deliverables、template(delivery/data/general)、locale；字符串/数组按B1上限验证。输出schema_version1/source=template、三岗位coordinator/implementer/reviewer，成员来源默认new_agent且skill_ids空、不赋runtime/model。岗位文本按支持的六locale选取，用户目标/约束原样进入方案。
- [x] 完整纯文件配对测试Expected: 通过；覆盖三模板、六locale、无候选ID、无执行字段和输入边界。

## Task 2：只读HTTP服务

**Files:** Create `server/internal/handler/squad_construction.go`；Modify `server/cmd/server/router.go`。

- [x] GET `/api/squads/construction-options`：RequireHumanActor、workspaceMember；owner/admin加入workspace scope；ListProjects仅返回lead_type=member且lead_id=当前用户的scope；ListSquads仅返回当前创建者且未归档scope。无scope时返回空候选，不能泄露资源或自动升级角色。
- [x] 候选Agent来自当前workspace的ListAgents，并复用memberCanWireAgent，不显示无法调用Agent；只返回id/name/runtime_bound，不输出instructions或密钥。人类成员来自本workspace的ListMembersWithUser，成员id按user_id表示。
- [x] POST `/api/squads/construction-suggestions`：最大128KiB严格单JSON，拒绝未知/尾随字段；再次读取scope名单并精确匹配kind/id，403拒绝已撤销或伪scope；调用纯模板返回建议。没有事务插入、任务、Builder或模型调用。
- [x] 正常路由接入位于静态路径先于`/{id}`；未来可扩展，不修改旧创建接口。
- [x] `go -C server build ./cmd/server` 和 `go -C server vet ./internal/handler`，Expected: exit0。禁止运行默认handler测试或默认数据库初始化。

## Task 3：Core客户端

**Files:** Create `packages/core/squads/construction.ts`、`construction.test.ts`；Modify `api/client.ts`、`squads/index.ts`。

- [x] 先写ApiClient fetch替身测试：options有scope且候选安全字段；suggestion的scope/workspace/source必须与请求一致；旧404、畸形响应和异步失败不得当成功，无静默fallback到空可建设方案。
- [x] 实现结构：

```ts
const scope = z.object({kind:z.enum(["workspace","project","squad"]),id:z.string().min(1),name:z.string()}).strict();
export const SquadConstructionOptionsSchema=z.object({
 scopes:z.array(scope),agents:z.array(z.object({id:z.string().min(1),name:z.string(),runtime_bound:z.boolean()}).strict()),
 members:z.array(z.object({id:z.string().min(1),name:z.string()}).strict()),
}).strict();
```

- [x] ApiClient增加 `getSquadConstructionOptions(signal?)`、`suggestSquadConstruction(input,signal?)`，复用this.fetch鉴权和AbortSignal，建议用TeamSuggestionSchema严格parse并检查请求workspace/source=template。不要导入从api反向引用自身的queries模块。
- [x] 定向Core测试和typecheck，Expected: 全部通过。

## Task 4：共享编辑面板与原手工方式

**Files:** Create `packages/views/modals/squad-construction-panel.tsx` 与旁测；Modify `create-squad.tsx`、`create-squad.test.tsx`；六语言 `modals.json`。

- [x] 原弹窗默认manual；新增明确按钮切换assisted，辅助面板只在首次进入后挂载，隐藏时查询disabled且取消在途建议。不自动调用模型。
- [x] 辅助面板展示scope选择、模板、名称/需求和约束，按钮“生成模板建议（不调用模型）”；无授权scope显示原因及返回手工入口，失败有主动重试且保留输入。
- [x] 结果可修改岗位名/职责、输出/验收要求、成员来源和队长，增删岗位；资源选择仅使用服务端候选。使用B1预检显示缺口，未解决的新Agent不得应用到可执行团队。
- [x] 用户选择重新生成时先明确确认替换，不静默覆盖已编辑内容。scope/user/workspace/卸载变化使请求generation token和AbortController失效，迟到结果不能应用或导航。
- [x] 点击“应用到手工建队表单”只传最终方案，父组件设置name/description/leaderId/selectedMembers，不发送createSquad。最终人工提交才沿用原create流程，并保留岗位role参数；不自动更新已有Agent。
- [x] 测试真实面板行为：生成/编辑/混用/人类队长禁止/重复Agent/缺运行时/无scope/错误恢复/取消/迟到/再生成确认/应用不创建，原create-squad全部断言保留。
- [x] 模板与错误文案新增六language键，模板岗位文案无假状态或自动执行承诺。

## Task 5：验证与交付

- [x] 纯Go配对测试、Core定向和完整单worker、Views新增及原modal/locale定向、Core/Views/Web类型、改动文件ESLint、ReadLints、git diff --check通过。
- [x] 独立只读审查候选泄露/撤权、请求scope/workspace、迟到响应、重生成和隐式创建，确认严重发现先失败回归再修复。
- [x] 保存本轮验证记录、更新真实完成范围；不自动提交/推送或启动服务。

## 模板接入阶段结果（历史；后续完整代码结果见下）

- 本轮代码在 `.multica/worktrees/assisted-team-20261221`，分支 `feat/assisted-team-construction-20261221`；未提交/合并/部署，原Agent分支工作树保持干净。
- 服务只返回经当前成员与作用域校验的候选和模板建议，无resource插入、Builder或模型任务。name/objective/constraints/模板六语言和输入限制有纯文件回归；真实HTTP/数据库权限仍未验收。
- 共享弹窗支持手动/需求模式，编辑岗位/成员/队长/简介，添加/移除岗位，缺资源阻塞，失败保留输入和方案，重新生成先确认；新Agent仍须单独手工创建/绑定。应用只填写原表单，不创建；最终手动点击才走旧API，旧逐成员失败warning保留。
- 人工简介与完整需求独立，防止将4096字需求截断为255字简介；父表单采用最终名称、简介、队长及已有成员岗位。需求/约束/验收仍在方案中，不声称已进入新的批次持久化模型。
- 独立审查两P2：约束编辑没有写入draft、请求跟随全局workspace；分别补失败回归后修复，同名称/目标一样同步约束，GET/POST均显式ID并清除slug优先级，响应再次校验scope/workspace/source。未重复派发审查，以覆盖回归与完整套件验收修复。
- 最终Core190文件/2529项、Views543文件/6714项全通过，退出0；含最新8客户端/8编辑/9父弹窗以及翻译回归。Core/Views/Web类型、改动ESLint、ReadLints、Go纯策略race/vet/后端编译通过。Web仅复用已安装依赖并生成mdx类型，不启动或打包。
- 证据在 `.superpowers/sdd/2026-12-21-team-suggestion-integration/`，RED、初次测试失败及最终完整输出均保留。新模板实际模型生成、Agent自动批次创建、幂等收据和真实权限/浏览器/部署验收均未完成；不能称整个需求辅助建队上线。
- [x] 模板阶段将C批次/AI服务/真实验收拆开，不冒称模板等于完整能力。

## 完整功能代码阶段（2026-12-21，优先于上述历史记录）

- [x] AI建议：采用无工具的平台LLM文本生成，不复用可调用平台工具的Agent Builder；必须明确费用勾选并使用展示的默认模型。平台必须已配置且MULTICA_LLM_MAX_RETRIES=0，非零/未配置明确不可用，不修改用户配置，不自动重试。真实模型未调用；提示/结构/权限注入/取消由替身回归验证。
- [x] 原始需求保护：模型仅建议岗位，用户名称、目标、约束和交付物保留为权威输入。生成后修改/再生成前确认、作用域及迟到隔离保持；新Agent可由用户明确选择runtime，未选择不能建设。
- [x] 原子确认：POST construction-confirmation与GET同ID收据恢复接入；新增Agent、Skill关联、Squad、成员与收据同事务，锁内工作区/成员/scope/runtime/invoke再授权，失败全回滚，commit后才publish。不派发任务或发布Skill。
- [x] 幂等与恢复：相同actor/workspace/client_request_id+同规范内容返回原结果，修改内容409；持久化收据防并发重复，已归档/删除结果404且不重建。客户端同步防双击，原payload同ID重试、主动GET恢复、取消提示可能已提交，按workspace/user保存未解决请求，成功仅清原ID。
- [x] 页面：最终批次审核、显式确认建设、失败恢复及运行时选择已接入；原子成功父页面仅刷新缓存/导航，不发第二次手工创建。原手工建Agent/建队及apply-manual保留；应用路径保存完整职责/约束/验收，实际成员角色映射写入团队instructions，不静默更新已有Agent。
- [x] 数据库验证：按上轮专用库问题的用户“全部完成”授权，只创建multica_team_construction_20261221，应用schema及627–628，运行原子/并发/回滚/撤权/收据/不派发/commit后事件回归。新用例连续两次通过，最终race及受影响handler/service/router/migrations完整测试通过。仅本轮库，业务库未改；本轮库已删除、pg_database匹配0。全包其他测试曾留下5个测试用户，清理以删除本轮专用库完成，不冒称所有fixture独立均零残留。
- [x] 最终验证：Core191文件2543项、Views543文件6721项全量通过，无跳过；Core/Views/Web类型、改动ESLint、ReadLints、go vet/后端编译及Web独立生产构建通过。纯AI和授权错误使用替身，未调用真实模型或Agent CLI；运行CLI guard无意外调用。
- [x] 独立审查4P2全部有失败回归和修复：岗位到成员映射丢失、apply手工丢需求、AI改写原需求、候选与确认权限不一致。另修真实测试清理顺序（创建Agent晚清理导致User删除失败），连续同库建设测试通过。缺失lint文件参数为验证命令错误，改实际文件后通过，没有放宽规则或关闭测试。
- [x] 627/628 source SQL与sqlc契约、workspace删除及测试actor清理接入；旧迁移内容不改。最初仅隔离分支验证，后已提交并合并master、获准应用本机业务库，具体见下；远端不推送。
- [ ] 真实模型质量/费用与正式配置验收：当前只有替身和不可用分支证据，不宣称任意CLI模型皆可用；管理员需选择接受平台无工具默认模型方案并批准一次有预算的真实调用。
- [x] 本地提交与master合并：功能46文件提交983865522，master不存在，按用户要求从main创建本地master；主线合并0bf32c373、辅助建队合并803a43359完成。唯一冲突为Agent草案计划，保留12/07状态主表与12/21说明。master业务源码与已验功能提交相同，只有四份计划文档差异；不改远端默认分支、不推送。
- [x] master构建复核：实际master的Core53定向、Views289定向通过，Agent纯请求校验及后端构建通过；独立Web build编译/TypeScript/26静态页退出0，自动生成的源码类型路径已复原。
- [x] 已授权本机部署：预检root.env为native localhost5432/multica_multica_176，API18256/Web13176，旧服务无监听。库只有608，用户明确批准先备份后609–628全部20项迁移及指定端口启动。备份native-before-master-20261221.dump（6715542字节，pg_restore列表验证通过）保留，迁移全部完成，无回滚。API health提交803a43359、readyz的db/migrations均ok；Web首页200，当前服务保留运行，未启动或替换Daemon/Electron。
- [x] 获准的真实浏览器建队验收：用户在原tab自行完成登录并连接运行时后，独立后台tab在木卫五工作区获取授权scope、只读模板建议200（16ms），改两个新Agent名称并明确选择真实已有Codebuddy runtime，第三岗位复用人工成员；审核最终输入/差异后确认返回201（41ms），实际进入新小队详情。指引包含原始约束、岗位与实际Agent/member映射；真实库为1Squad/3成员/2新Agent/1收据/0任务。通过正常UI归档本轮小队和2Agent，最后只读核验归档1/2、任务0、收据1；未改用户凭据或派任务。AI未配置故按钮禁用，按明确授权不收费调用；这不是AI质量或所有故障场景实测。QA tab已关闭，用户原tab与服务保持。截图捕获与目标tab的snapshot状态不一致，不用该截图证明详情展示，采用DOM/network/DB交叉证据。

技术取舍：平台无工具LLM替代runtime Builder进行建议，以保证生成阶段没有资源创建工具；仅允许明确展示默认模型且零传输重试。代价是不能直接选择任意现有CLI执行器，配置缺失时AI禁用、模板和人工可用。缺失模型/正式部署授权不通过“全部完成”伪造通过记录。

## Builder 状态恢复补充交付（2026-12-22）

- [x] 实时端点修复提交 `7e76819dc`：显式裸 ws/wss origin 补 `/ws`，保留代理路径与查询参数，非法地址按已有 API origin 派生；部署统一使用 `ws://localhost:18256/ws`。
- [x] 完成回补提交 `6cc391529`：Builder 仅前台有 pending 时每5秒读取权威状态；挂载/聚焦重新校验，pending 转空或换头后回读消息，两种消息缓存保持一致。同一 task 已持久化的回复解除输入器 busy，旧回复不清除新一轮运行，停止不再取消已完成运行。
- [x] 用户明确批准处理全量 Web 的8项颜色基线失败；提交 `719bd1f49` 只增加测试对不透明3/6位十六进制颜色的支持，并同步首页两个浅色文字令牌，不降低 WCAG 门槛，不修改共享主题。
- [x] 最终 Web 全量40文件313项通过，Builder/工作区/聊天消息及状态标签4文件73项定向通过，Web/Views类型、改动ESLint、ReadLints及生产构建通过。前次命令误写状态测试 `.tsx` 未匹配，最终按真实 `.test.ts` 覆盖，不沿用错误统计。
- [x] 原API/Web会话后台进程已退出后，在原端口恢复已有授权产物，改用持续IDE终端（API终端2、Web终端3）；当前API代码仍为 `803a43359`，只读/健康核验通过，最终Web产物来自 `719bd1f49`，目录 `apps/web/.multica/builder-final-20261222`。不执行新迁移、启动Daemon或修改用户运行。
- [x] 原Builder会话及最终独立标签已实测 `[ws] connected`、pending接口200无task、最近assistant回复已保存且可见、无“输入中”/“排队中”状态；没有点击结束、发送消息或执行模型。原tab保留，验收tab关闭。之前浏览器自动化超时已解除；这仅证明当前完成状态恢复，不宣称新收费模型流的全场景验收。

本次独立记录与完整原始测试输出保存在 `.superpowers/sdd/2026-12-21-builder-completion-recovery/`；此前失败日志保留。

## Builder 按需配置与真实阶段计划（2026-12-22）

用户已批准截图分析后的完善方案。普通对话不强制重复输出完整配置；真正建议/修改配置时仍输出完整 `<agent_draft>`，不采用增量补丁或提前标记完成。显示、输出政策和旧会话升级分别验证。

- [x] 先补纯协议与组件失败回归：无配置问候不改变草案；拆分标签能识别隐藏配置阶段；真正完成前仍可停止；Builder完整耗时使用“完成”而非“回复”，普通聊天不变。
- [x] `packages/core/agents/builder-protocol.ts` 新增纯文本配置输出识别；`packages/views/agents/create/builder-conversation.tsx` 在原始task文本流上计算“正在更新智能体配置”；`chat-message-list.tsx`只透传可选标签/耗时口径，`task-status-pill.tsx`不覆盖重试/等待阶段。六语言在agents文案中接入。
- [x] 从 `server/internal/handler/agent_builder.go` 分离产品规则到可单独Go测试的policy文件，取消every-response规则。`daemon.go`统一claim组装为已识别Builder carrier覆盖最新规则；普通agent/Mika保持原规则，旧载体数据库内容不写回，已派发运行不追溯修改。
- [x] 协议/Core、Views调用方与翻译、纯Go政策与后端构建、类型/lint验证通过后提交master。使用已有IDE终端更新本机API18256/Web13176，保留原产物，不执行迁移或模型调用；现有会话仅只读验收，真实模型是否遵循新指令不冒称通过。

验收命令：`pnpm --filter @multica/core test agents/builder-protocol.test.ts --maxWorkers=1`；`pnpm --filter @multica/views test chat/components/chat-message-list.test.tsx chat/components/task-status-pill.test.ts agents/create/builder-workspace.test.tsx locales/parity.test.ts --maxWorkers=1`；`go -C server test internal/handler/agent_builder_policy.go internal/handler/agent_builder_policy_test.go`。

最终代码提交 `11e5679ae`：Core191文件2550项、Views544文件6730项全量通过，纯Go产品政策与身份隔离race通过，Core/Views/Web类型及ESLint/ReadLints、go vet/API与Web构建通过。独立审查发现原隐藏配置跨thinking事件会泄漏，补失败回归后按同任务文本区间映射隐藏，非文本事件保留。Web构建GitHub最新release查询403属于下载页降级告警，构建仍退出0，不称外部查询成功。

本机已在空闲队列下更新API/Web，health提交 `11e5679ae`、readyz正常，Web13176返回200，API终端2/Web终端3继续运行。未执行迁移、重建会话、启动Daemon或发模型请求；旧Builder规则在下一次claim覆盖，已执行运行不改。真实原会话只读浏览器核验历史足注为“55s/38s/42s/44s/40s 内结束”、没有“内回复”、无原始配置标签与输入中。配置生成阶段/Stop/重试由组件回归验证，不以历史回读冒充一次新模型生成；不保证任意CLI模型必然遵循按需输出规则。验证证据在 `.superpowers/sdd/2026-12-22-builder-config-progress/`。
