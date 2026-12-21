---
task_id: multica-team-suggestion-foundation-20261221
stage: execution-plan
author: 主协调员
date: 2026-12-21
run_mode: manual
---

# 团队建议基础 B1 Implementation Plan

> **For agentic workers:** 按已选择的串行方式在当前会话执行，使用 checkbox 记录；遵循先失败回归、最小实现、最终验证。用户已确认需求辅助建设团队设计。本计划只交付 B 阶段的可独立测试基础，不冒充整个辅助建队已完成。

**Goal:** 统一模板、模型和人工编辑的团队建议结构，提供无模型模板构造与明确的资源缺口预检。

**Architecture:** 在 packages/core/squads 放置纯 schema/构造及独立预检模块；所有数据来自显式输入，不访问网络、数据库、localStorage 或执行器。方案仅建议配置，不能授予权限或创建资源。服务端生成与原子建设为下一独立工作单元。

**Tech Stack:** TypeScript、Zod、Vitest、既有 Core 导出。

**Spec:** `docs/superpowers/specs/2026-12-21-assisted-team-construction-design.md` 的第5–7、9–10节。

## 基线与范围

- A 阶段已有独立分支交付，不能按主分支历史计划重新实现。以 `.multica/worktrees/agent-draft-20261202` 的 `e9514a379` 为基础；本轮纯请求校验已复验通过。
- 新工作树 `.multica/worktrees/assisted-team-20261221`，分支 `feat/assisted-team-construction-20261221` 从该提交派生；主工作树和原 Agent 分支不修改业务源码。
- 本计划无DB测试/迁移/服务/模型调用/提交推送。需要依赖时仅复用机器上已安装且可核验版本，不安装新包。
- 输出最多12岗位、每岗位最多20项交付/验收/协作/Skill建议，为本期防异常模型输出的上限；不是团队业务规模限制。
- catalog 是调用方已获得授权候选的只读快照。此纯模块不构成服务端授权，确认阶段仍需锁内复检，不能给任意列表贴上可信标签。
- 成员来源为 existing_agent / new_agent / member，保留用户修改；模板构造只拼装输入及明确模板，不宣称分析任意自然语言或真实资源已存在。

## Task 1：结构契约与模板构造

**Files:** 新增 `packages/core/squads/team-suggestion.ts` 和 `team-suggestion.test.ts`。

- [x] 写失败测试，检查新Agent/已有Agent/人类的互斥来源、严格未知字段、角色和长度限制、schema_version以及模板保留用户输入。基础测试：

```ts
import { expect, it } from "vitest";
import { TeamSuggestionSchema, buildTemplateTeamSuggestion } from "./team-suggestion";
const input = { workspace_id: "ws-1", name: "交付团队", objective: "修复登录", constraints: ["不得合并代码"], deliverables: ["PR和测试报告"] };
const roles = [{ id: "lead", title: "队长", responsibility: "协调交付", instructions: "规划并分工", deliverables: ["计划"], acceptance: ["人工确认"] }];
it("constructs an editable template without assigning execution resources", () => {
  const result = buildTemplateTeamSuggestion(input, roles);
  expect(result.source).toBe("template");
  expect(result.objective).toBe(input.objective);
  expect(result.roles[0]?.agent).toMatchObject({ kind: "new_agent", name: "队长", skill_ids: [] });
  expect(result.roles[0]?.agent).not.toHaveProperty("runtime_id");
  expect(result.roles[0]?.agent).not.toHaveProperty("model");
});
it("rejects an unrecognised permission-bearing field", () => {
  const result = buildTemplateTeamSuggestion(input, roles);
  expect(TeamSuggestionSchema.safeParse({ ...result, owner_id: "other" }).success).toBe(false);
});
```

- [x] 执行 `pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core test squads/team-suggestion.test.ts --maxWorkers=1`，Expected: 模块不存在失败；不连接服务。
- [x] 实现如下纯契约，后续可按相同类型扩充测试：

```ts
import { z } from "zod";
const id = z.string().trim().min(1).max(128);
const text = z.string().trim().min(1).max(4096);
const items = z.array(text).max(20);
const AgentChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("existing_agent"), agent_id: id }).strict(),
  z.object({ kind: z.literal("member"), member_id: id }).strict(),
  z.object({ kind: z.literal("new_agent"), name: z.string().trim().min(1).max(200), description: text, instructions: z.string().trim().min(1).max(32768), runtime_id: id.optional(), model: id.optional(), skill_ids: z.array(id).max(20) }).strict(),
]);
export const TeamSuggestionSchema = z.object({
  schema_version: z.literal(1), source: z.enum(["template", "model", "manual"]), workspace_id: id,
  name: z.string().trim().min(1).max(200), objective: text, constraints: items, deliverables: items,
  leader_role_id: id,
  roles: z.array(z.object({ id, title: z.string().trim().min(1).max(200), responsibility: text, reason: text,
    deliverables: items.min(1), acceptance: items.min(1), collaborates_with: z.array(id).max(20), agent: AgentChoiceSchema,
  }).strict()).min(1).max(12),
}).strict();
export type TeamSuggestion = z.infer<typeof TeamSuggestionSchema>;
export interface TeamRoleTemplate { id: string; title: string; responsibility: string; instructions: string; deliverables: string[]; acceptance: string[] }
export function buildTemplateTeamSuggestion(input: Pick<TeamSuggestion, "workspace_id" | "name" | "objective" | "constraints" | "deliverables">, templates: TeamRoleTemplate[]): TeamSuggestion {
  return TeamSuggestionSchema.parse({ ...input, schema_version: 1, source: "template", leader_role_id: templates[0]?.id,
    roles: templates.map((role) => ({ id: role.id, title: role.title, responsibility: role.responsibility, reason: role.responsibility,
      deliverables: [...role.deliverables], acceptance: [...role.acceptance], collaborates_with: templates.filter((other) => other.id !== role.id).map((other) => other.id),
      agent: { kind: "new_agent", name: role.title, description: role.responsibility, instructions: [role.instructions, input.objective, ...input.constraints].join("\n\n"), skill_ids: [] },
    })),
  });
}
```

- [x] 重跑同命令 Expected: 全部通过；补空模板、非法版本/来源、过长输入、每种成员来源与未知执行字段反例。

## Task 2：资源与岗位预检

**Files:** 新增 `packages/core/squads/team-suggestion-inspection.ts` 与旁测。

- [x] 写失败回归：已有Agent缺失/未绑定、人类队长、重复岗位/成员、缺队长/协作引用、自指协作、跨工作区、新Agent runtime/模型/Skill缺失，以及用户换来源后方案仍可解析。

```ts
import { expect, it } from "vitest";
import { buildTemplateTeamSuggestion } from "./team-suggestion";
import { inspectTeamSuggestion } from "./team-suggestion-inspection";
const draft = buildTemplateTeamSuggestion({ workspace_id: "ws-1", name: "团队", objective: "交付", constraints: [], deliverables: [] }, [{ id: "lead", title: "队长", responsibility: "协调", instructions: "规划", deliverables: ["计划"], acceptance: ["确认"] }]);
const catalog = { workspace_id: "ws-1", agents: [{ id: "a-1", runtime_bound: true }], members: [{ id: "m-1" }], runtimes: [{ id: "r-1", model_ids: ["model-1"] }], skill_ids: ["s-1"] };
it("reports an unbound suggestion rather than constructing a fake runtime", () => {
  expect(inspectTeamSuggestion(draft, catalog).issues).toContainEqual({ code: "runtime_required", role_id: "lead" });
});
it("supports an existing authorised candidate chosen by the user", () => {
  const edited = { ...draft, roles: draft.roles.map((role) => ({ ...role, agent: { kind: "existing_agent", agent_id: "a-1" } })) };
  expect(inspectTeamSuggestion(edited, catalog).can_build_team).toBe(true);
});
```

- [x] 执行 `pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core test squads/team-suggestion-inspection.test.ts --maxWorkers=1`，Expected: 缺模块失败。
- [x] 实现以下预检，不执行任何创建动作：

```ts
import { TeamSuggestionSchema, type TeamSuggestion } from "./team-suggestion";
export interface TeamSuggestionCatalog {
  workspace_id: string; agents: { id: string; runtime_bound: boolean }[]; members: { id: string }[];
  runtimes: { id: string; model_ids: string[] }[]; skill_ids: string[];
}
export type TeamSuggestionIssueCode = "malformed" | "workspace_mismatch" | "duplicate_role" | "leader_missing" | "leader_must_be_agent" | "collaboration_invalid" | "duplicate_member" | "agent_unavailable" | "member_unavailable" | "runtime_required" | "runtime_unavailable" | "model_unavailable" | "skill_unavailable" | "duplicate_skill";
export interface TeamSuggestionIssue { code: TeamSuggestionIssueCode; role_id?: string }
export function inspectTeamSuggestion(value: unknown, catalog: TeamSuggestionCatalog): { draft: TeamSuggestion | null; issues: TeamSuggestionIssue[]; can_build_team: boolean } {
  const parsed = TeamSuggestionSchema.safeParse(value);
  if (!parsed.success) return { draft: null, issues: [{ code: "malformed" }], can_build_team: false };
  const draft = parsed.data;
  const issues: TeamSuggestionIssue[] = [];
  const add = (code: TeamSuggestionIssueCode, role_id?: string) => { issues.push(role_id ? { code, role_id } : { code }); };
  if (draft.workspace_id !== catalog.workspace_id) add("workspace_mismatch");
  const ids = new Set<string>();
  const resources = new Set<string>();
  const leader = draft.roles.find((role) => role.id === draft.leader_role_id);
  if (!leader) add("leader_missing");
  else if (leader.agent.kind === "member") add("leader_must_be_agent", leader.id);
  for (const role of draft.roles) {
    if (ids.has(role.id)) add("duplicate_role", role.id);
    ids.add(role.id);
    if (role.collaborates_with.some((target) => target === role.id || !draft.roles.some((other) => other.id === target))) add("collaboration_invalid", role.id);
    const agent = role.agent;
    if (agent.kind !== "new_agent") {
      const resourceId = agent.kind === "existing_agent" ? agent.agent_id : agent.member_id;
      const key = `${agent.kind}:${resourceId}`;
      if (resources.has(key)) add("duplicate_member", role.id);
      resources.add(key);
      if (agent.kind === "member") {
        if (!catalog.members.some((member) => member.id === agent.member_id)) add("member_unavailable", role.id);
      } else {
        const existing = catalog.agents.find((candidate) => candidate.id === agent.agent_id);
        if (!existing) add("agent_unavailable", role.id);
        else if (!existing.runtime_bound) add("runtime_required", role.id);
      }
    } else {
      const runtime = catalog.runtimes.find((candidate) => candidate.id === agent.runtime_id);
      if (!agent.runtime_id) add("runtime_required", role.id);
      else if (!runtime) add("runtime_unavailable", role.id);
      if (agent.model && !runtime?.model_ids.includes(agent.model)) add("model_unavailable", role.id);
      if (agent.skill_ids.some((skill) => !catalog.skill_ids.includes(skill))) add("skill_unavailable", role.id);
      if (new Set(agent.skill_ids).size !== agent.skill_ids.length) add("duplicate_skill", role.id);
    }
  }
  return { draft, issues, can_build_team: issues.length === 0 };
}
```

- [x] 重跑同命令 Expected: 全部目标通过。预检结果保留可编辑draft，即使资源不足，也不强行填runtime或替换选择。

## Task 3：导出与验证

**Files:** 修改 `packages/core/squads/index.ts`，保留 `export * from "./stores";`，新增：

```ts
export * from "./team-suggestion";
export * from "./team-suggestion-inspection";
```

- [x] 定向完整运行：`pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core test squads/team-suggestion.test.ts squads/team-suggestion-inspection.test.ts --maxWorkers=1`，Expected: 所有目标通过。
- [x] 类型：`pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core typecheck`，Expected: exit0；不能用宽泛断言掩盖类型错误。
- [x] ESLint：`pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core exec eslint squads/team-suggestion.ts squads/team-suggestion-inspection.ts squads/team-suggestion.test.ts squads/team-suggestion-inspection.test.ts squads/index.ts`，Expected: 无新增error。
- [x] 全Core：`pnpm --dir /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 --filter @multica/core test --maxWorkers=1`，Expected: 无失败；日志保留完整输出，原失败按实际归因。
- [x] 独立只读审查结构/预检/权限语义，重要发现先失败回归再修复。`git -C /Users/wangjf/Workspace/NovaMultica/multica/.multica/worktrees/assisted-team-20261221 diff --check` exit0。
- [x] 更新本文件checkbox并说明剩余边界；不自动提交、推送、合并或部署。

## 本轮完成记录

- 独立工作树 `assisted-team-20261221`：新增两份纯模块、两份旁测，更新 squads/index.ts；未提交/合并。原 Agent 分支工作树保持干净。
- 两个模块缺失时定向回归先失败；实现后31项定向测试全部通过。新增测试最初不符合 noUncheckedIndexedAccess，改为明确取得并校验fixture岗位、收窄成员类型，不放宽产品schema或TS设置。
- Core 类型、五个改动文件 ESLint、ReadLints、diff检查通过；全Core189文件/2521项通过，退出0，无跳过。
- 独立只读审查未发现本B1范围可确认的严重缺陷；model可选不证明runtime有默认模型，can_build_team只表示本地预检通过，不是服务端权限或执行保证。
- 已安装依赖只以忽略的node_modules符号链接复用；未安装新包，不改原依赖。日志保存在 `.superpowers/sdd/2026-12-21-team-suggestion-foundation/core-full.log`，验证边界在同目录verification.json。
- 本次没有UI接入、模型生成服务、批次数据库事务或部署，不把B1基础完成当作用户已能自动建队。

## 后续边界（不在本次B1完成声明内）

B2新增生成服务：结合既有授权候选及上下文生成建议；管理员/项目负责人/团队创建者资格由服务端验证，显式模型调用受独立入口限制。现有Builder依赖真实任务载体，须保留“生成不是建设”的记录与权限边界；模板不伪装AI。

B3共享建队页面：双模式、模板选择/需求输入、可编辑岗位、复用或新建来源、草稿隔离、保留修改的重生成、错误恢复和六语言。接入B1契约并继续保留旧人工路径，不能只写纯函数就称UI已完成。

C原子确认：新Agent/Squad/成员与幂等收据同事务、锁内授权和响应丢失恢复。具体迁移/生命周期及新DB测试须在独立计划与授权下执行，不在B1凭空新增表。

D真实验收部署：独立批准测试资源和服务范围后执行；本轮未启动服务、模型或操作业务库。
