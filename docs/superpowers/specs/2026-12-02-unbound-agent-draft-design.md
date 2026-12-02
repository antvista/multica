---
task_id: multica-unbound-agent-draft-design-20261202
stage: design-spec
author: 主协调员
date: 2026-12-02
run_mode: manual
---

# 未绑定运行时的 Agent 草案：最小设计

## 1. 目标与授权边界

允许用户先保存 Agent 的名称、说明和岗位职责，再选择真实运行时；保存成功不代表可执行。草案复用现有普通 Agent 的未绑定状态，不建立假运行时、Daemon 或独立岗位实体。

本轮只编写设计。用户确认书面规格后再编写实施计划，不能据此修改业务代码、数据库或部署。实际创建试点 Agent、发布/绑定 Skill、派发任务及模型调用仍分别遵循明确授权；本规格不授予这些操作权限。

关联计划：[当前进展与未完成工作计划](../plans/2026-11-27-progress-and-remaining-work.md) 的 Task 4。既有项目「Skill 岗位试点 — 数据工程」保持 planned，负责人 dev；Mika、现有运行时及 Skill 草稿不变。本功能不自动将 Agent 关联该项目，不增加项目/岗位绑定模型。

设计基线：源码 `24b3aca83`，当前受控 API/Web 运行代码为 `29ca61a7b`。运行版本不随设计文档提交变化。

## 2. 已核实的现状

| 边界 | 现有实现 | 本设计使用方式 |
| --- | --- | --- |
| 未绑定数据状态 | 迁移 `251_agent_runtime_unbind.up.sql` 已允许 `agent.runtime_id` 为 NULL | 直接保存普通 Agent，新增数据库迁移不必要；不改历史 SQL |
| 模式与状态 | `001_init.up.sql` 要求 runtime_mode 为 local/cloud，status 默认 offline | 新草案 runtime_mode 存 local 作为合法占位值，status 为 offline；不声称已选择本地执行器 |
| 创建接口 | `server/internal/handler/agent.go` 要求 runtime_id，并依赖实际 runtime 做权限、参数校验和事务锁 | 新增显式草案分支，不能仅删除必填检查 |
| 读取与显示 | 响应已用 runtime_id 空串、runtime_bound=false 表示未绑定；Core 有 `isAgentRuntimeBound` | 保留既有 wire 语义，不新增 draft/saved/ready 状态枚举 |
| 不可执行判定 | `service.AgentReadiness` 无 runtime 时返回 agent_runtime_required | 复用现有门禁并验证所有相关新触发路径，不能只禁用按钮 |
| 历史重试 | `runtime_retry_binding_test.go` 明确要求解绑后仍保留沿用父 runtime 的 retry child，claim 拒绝不匹配绑定 | 保留恢复合同，不将禁止实际执行扩大为删除所有历史队列记录 |
| 手工创建页 | 无 runtime 会回跳；表单自动选 runtime；成功可能加入 Squad 并进入 done 页 | 草案意图独立处理，去掉该模式中的自动绑定/执行引导 |
| 客户端解析 | `api.createAgent` 当前直接 fetch，并非已有完整 Agent Zod 解析链 | 本次新增创建响应的有限解析与畸形响应测试，不全量重构 Agent API |

现状证据为上述源码和现有回归；没有在本轮执行数据库或运行测试。历史注释中“所有入口拒绝”不是逐入口证据，实施需执行第 8 节矩阵。

## 3. 方案取舍

选择：**显式保存草案 + 复用未绑定 Agent**。

- 缺 runtime 自动降级成草案：改动看似小，但会把客户端漏传/错误 ID 误认为用户意图；不采用。
- 新建独立草案表或生命周期：隔离充分，但增加转换、权限、查询和迁移成本；当前只需先保存配置，不采用。
- 临时离线 runtime / 伪造 Daemon / 先绑定后解绑：不符合无执行器关联目标，不采用。

草案是产品呈现，不是持久化的新类型。首次无运行时保存的 Agent 与曾绑定后解绑的 Agent 使用同一未绑定信号；UI 不声称后者从未执行过。

## 4. API 保存契约

### 4.1 创建意图

沿用 `POST /api/agents`，新增可选布尔字段 `save_as_draft`。

| 输入 | 行为 |
| --- | --- |
| save_as_draft 缺省或 false + 有效 runtime_id | 原普通创建；真实 runtime 的工作区、访问权、provider 和参数校验均保留 |
| save_as_draft 缺省或 false + 缺 runtime_id | 保留原必填错误，不自动降级 |
| save_as_draft=true + runtime_id 完全省略 | 校验安全配置后保存未绑定 Agent |
| save_as_draft=true + runtime_id 字段存在（含空串/null） | 400，reason_code=agent_draft_runtime_conflict；不忽略用户提交字段 |
| save_as_draft 为 null、字符串或数字 | 400 参数错误，不能把非布尔值作为 false/true |
| 普通创建的无效、跨工作区或无权限 runtime_id | 保留原错误；不得创建草案作为 fallback |

Core 规范请求必须省略 runtime_id；响应的空串约定不等于请求的省略规则。

### 4.2 可保存配置与拒绝边界

草案分支允许 name、description、instructions、avatar_url，以及已有 visibility、permission_mode、invocation_targets、max_concurrent_tasks。沿用现有长度、名称冲突、头像处理、权限目标和并发数校验；未指定 owner，所有者始终来自当前认证用户。默认 private，不增加公开可调用权限。

草案 UI 首期只编辑名称、说明和职责，沿用默认私有；不增加权限配置面板。其他允许字段是既有 API 的配置契约，并不增加执行资格。

运行相关字段若非空，草案分支返回 400、reason_code=agent_draft_execution_config_not_allowed：runtime_config、custom_env、custom_args、mcp_config、model、thinking_level、service_tier、composio_toolkit_allowlist、skill_ids、conversation_starters。字段省略或其现有类型的空值（空串、空数组、空对象、null）可规范化为空；错误的非空类型仍拒绝。草案客户端一律省略这些字段，不通过清洗来悄悄丢弃真实配置。

template 仅沿用手工创建的既有统计语义，不能触发 Builder。请求中的 owner_id、status、runtime_mode 或其他未定义字段不能赋予客户端控制权；不改变普通创建对未知字段的兼容行为。

### 4.3 持久化及副作用

- 使用现有 Agent 插入事务，持久化 runtime_id=NULL、runtime_mode=local、status=offline；不创建 runtime、Daemon、profile、Skill 绑定、Builder 会话、聊天会话或任务。
- 保留工作区存在性与创建事务的锁边界，普通创建仍持有 runtime 访问锁。草案没有 runtime，不能查询/锁虚构 ID，也不能跳过与 runtime 无关的校验。
- 成功返回 201 和普通 Agent 响应：runtime_id=""、runtime_bound=false、status=offline。无 online runtime 投影，不增加新响应状态枚举。
- 现有 AgentCreated 通知、访问目标记录及非执行性审计允许保留；这些不计为派发任务。草案分支不调用在线 runtime 的状态协调。
- 非草案创建、Mika 专用创建路径与身份保持原规则。

## 5. Core 与共享页面

### 5.1 客户端

`CreateAgentRequest` 表达普通创建与草案保存两种互斥意图，不能把 runtime_id 直接全局变 optional 而允许普通请求漏传。普通请求保留原类型用途，草案请求明确 save_as_draft=true 并省略 runtime_id。

创建响应按仓库规范通过限定的 Zod schema 与 `parseWithFallback`：保留已有响应字段，不将缺失/畸形 ID 当成功；草案提交结果还必须符合未绑定不变量。未知状态使用既有安全回退，缺少旧服务器的 runtime_bound 时按 runtime_id 判断，矛盾数据 fail closed。不要扩展成 list/get/update 全链重构。

旧服务器不支持草案意图时返回既有必填错误，UI 显示失败、保留表单；不能自动补 runtime、反复尝试写入或导航到成功页。普通已安装客户端依然按原路径创建。

### 5.2 手工流程

- 现有运行时选择页增加“先配置，保存草案”；导航到既有 manual 路由并显式传递草案模式，不增加全局路由。
- 模式不自动选择首个运行时、不因缺 runtime 回跳、不打开 AI Builder。直接普通 manual 地址缺 runtime 时仍沿用原流程。
- 草案入口不继承 duplicate/squad/template 的执行性上下文；来自 Squad 的用户若选择草案，明确不自动入队/加入 Squad。复制、AI 创建及旧创建弹窗不改造为草案流程。
- 表单按“可保存配置”判断按钮可用，隐藏 runtime/provider/model、Skill 绑定与执行相关区域；避免已存草稿污染普通创建模式，沿用现有工作区/用户草稿隔离。
- 保存中禁止重复提交；失败保留用户输入。服务端成功并校验响应后更新 TanStack Query 缓存、只清理本次手工草稿，replace 到现有 Agent 详情页。
- 不使用现有 agent-created done 页的“开始使用/分配/mention”引导。详情沿用未绑定提示及绑定入口；保存草案不弹出聊天或新任务。
- Web 和 Desktop 共用 `packages/views`、NavigationAdapter；不引入 next/router 到共享组件，不创建 Desktop 专属状态或新路由。
- 新文案遵循仓库六语言约定和既有组件交互；只说明“已保存，尚未绑定运行时”，不称“在线/就绪”。

## 6. 执行门禁与历史行为

不绑定 runtime 是不可实际执行的充分条件，但不是新的全局暂停开关。行为按入口区分：

| 入口 | 未绑定时要求 | 允许保留的非执行行为 |
| --- | --- | --- |
| 草案保存/配置编辑 | 无任务、Builder 或模型调用 | 普通 Agent 行、权限目标、缓存与通知 |
| Chat 发送 | 在消息/任务写入前拒绝；预检与事务内复检一致，409 + agent_runtime_required | 已有空会话可以读取；不要求本次新增会话禁令 |
| Issue 分配、状态推进、评论 mention | 不为该 Agent 创建执行尝试；报告 skipped/blocked 和 agent_runtime_required，不能报已派发 | 原契约允许保存任务状态/负责人或评论，不把整请求伪装成失败 |
| 手工 rerun | 未绑定预检必须在取消/清理 pending slot 等副作用前拒绝；不新增任务 | 已有历史可读 |
| 活跃 Autopilot 创建/恢复及直接 run_only dispatch | 阻止未绑定目标的新派发；保留现有错误/skip协议，不自动换 runtime | 既有暂停配置和拒绝记录 |
| 用户 wakeup、系统 child/squad 路径 | 无未绑定目标的新任务，不自动启用规则或加入 Squad | 既有none/blocked/暂停结果可保留 |
| 历史自动 retry child | **保留现有恢复合同**：可以保留父runtime上的queued记录，但无当前绑定时claim不能开始执行 | 历史尝试、排队恢复记录，不宣称已执行 |
| 真实 runtime 重新绑定 | 绑定事务只修改配置；不得自动执行本次草案 | 普通有效绑定及历史配置继续可用 |

入口现有错误形式不统一不代表全部需要重写。仅统一本功能涉及的 Chat 预检/事务拒绝，修正已定位的 rerun 拒绝偏晚风险，其他入口以其现有理由字段表达不派发。实施计划逐入口验证，不把 `AgentReadiness` 当所有写入的唯一必经位置。

实际执行时必须基于当前 Agent/runtime 工作区、访问权及绑定关系重检，防止请求预检后解绑、换绑或撤销访问。既有 claim/恢复保护不能为了允许草案创建而放宽。

## 7. 后续绑定与非目标

首次保存且从未执行的草案，后续通过已有运行时绑定入口选择真实有权限的 runtime，按真实 provider 重验执行参数、更新对应 runtime_mode；无效/跨工作区/无权目标拒绝，原职责保留。绑定本身不新建或派发任务；该草案的首次执行必须来自后续明确操作。

曾绑定后解绑的 Agent 不等于首次草案。它可能保留 queued retry child；重新绑定后，这些既有记录是否能被 claim 仍遵循原恢复合同，以及当前 runtime/workspace/权限/绑定校验。不得用“绑定不派发”改成冻结或删除历史恢复记录，也不得把既有记录的恢复描述为绑定接口新建了任务。

本设计不新增独立岗位系统、runtime 创建接口、伪Daemon、Skill发布审核系统、模型测试按钮、批量草案转正、draft专用数据表、历史retry删除策略或企业部署能力。不改变项目负责人、Mika、已有Skill正文/版本/绑定及真实机器人。

## 8. 验收矩阵与证据要求

| 层级 | 必须覆盖的行为 |
| --- | --- |
| Handler/数据库集成 | true+省略runtime保存成功；返回未绑定信号/合法local与offline；所有者/私有默认正确；无runtime/Skill/task/Builder新增；名称冲突、权限撤销/工作区删除不误写 |
| 请求矩阵 | 普通缺runtime仍拒绝；非法/跨工作区/无权runtime不降级；true+空串/null/有效runtime拒绝；非布尔意图拒绝；非空执行配置/Skill/starters拒绝；原有bound创建/provider校验通过 |
| 执行矩阵 | Chat预检和事务解绑竞态；issue分配/推进/mention无新任务且理由可见；rerun拒绝前无清理；Autopilot/run_only与wakeup/squad不派发；claim对无绑定拒绝 |
| 历史回归 | `runtime_retry_binding_test.go` 原恢复child保留与claim拒绝不退化；绑定/换绑和runtime删除继续保护原任务/会话 |
| Core | 两种请求意图互斥、草案字段省略、响应解析/安全回退/矛盾信号；旧服务器失败与畸形成功响应不进入详情 |
| Views组件 | 显式草案入口、无自动runtime/Builder/Skill/Squad；可保存/可执行分离；失败保留输入、成功进入未绑定详情；用户/工作区及普通草稿不串扰 |
| 平台接入 | 同一共享手工路由在Web与Desktop接入；旧创建弹窗和AI/duplicate路径不退化；新文案六语言一致 |
| 获准真实E2E | 专用身份/工作区创建草案，HTTP和UI验证未绑定；直接执行请求被拒绝，绑定动作本身不派发；精确清理本轮资源并核对零残留 |

默认验证不得调用真实Agent CLI/模型，不使用或修改Mika。数据库测试必须有明确隔离目标/写入清理授权，Desktop组件与类型检查不等于获准启动Electron。真实E2E、服务切换、数据库迁移与打包不由本设计自动授权。

实施前写失败回归，保持原权限/provider/历史恢复断言；成功声明需要真实命令和退出码，不以静态设计代替门禁通过。任何入口发现未覆盖的任务写入，先定位最小影响再修复，不用跳过测试或扩展为全面调度重构。

## 9. 交付与回退

书面规格确认后编写实施计划：按后端创建/门禁 → Core契约 → Views共享入口 → 隔离验证拆分，逐批验证真正中间快照。新功能不依赖迁移；回退时移除草案创建入口并恢复旧创建必填合同，已保存未绑定Agent仍按现有数据模型读取，不删除职责/历史或制造绑定。

已有运行服务不因设计/代码提交自动更新。实际新增试点Agent须在功能部署验证后确认具体对象与写入范围，发布/绑定Skill和模型执行继续分开审批。设计验收完成不等于Agent已落地。
