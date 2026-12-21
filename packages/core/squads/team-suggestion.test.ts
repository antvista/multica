import { describe, expect, it } from "vitest";
import { TeamSuggestionSchema, buildTemplateTeamSuggestion, type TeamSuggestion, type TeamRoleTemplate } from "./team-suggestion";

function getRole(value: TeamSuggestion, index = 0) {
  const role = value.roles[index];
  if (!role) throw new Error("missing fixture role");
  return role;
}

const input = {
  workspace_id: "ws-1", name: "交付团队", objective: "修复登录",
  constraints: ["不得合并代码"], deliverables: ["PR和测试报告"],
};
const roles: [TeamRoleTemplate, TeamRoleTemplate] = [
  { id: "lead", title: "队长", responsibility: "协调交付", instructions: "规划并分工", deliverables: ["计划"], acceptance: ["人工确认"] },
  { id: "review", title: "复核", responsibility: "独立复核", instructions: "核对证据", deliverables: ["复核记录"], acceptance: ["可复查"] },
];

it("constructs editable template suggestions without assigning execution resources", () => {
  const result = buildTemplateTeamSuggestion(input, roles);
  expect(result).toMatchObject({ ...input, schema_version: 1, source: "template", leader_role_id: "lead" });
  const lead = getRole(result);
  expect(lead.agent).toMatchObject({ kind: "new_agent", name: "队长", skill_ids: [] });
  expect(lead.agent).not.toHaveProperty("runtime_id");
  expect(lead.agent).not.toHaveProperty("model");
  expect(getRole(result).collaborates_with).toEqual(["review"]);
  expect(lead.agent.kind === "new_agent" && lead.agent.instructions).toContain(input.objective);
  expect(lead.agent.kind === "new_agent" && lead.agent.instructions).toContain(input.constraints[0]);
});

it("does not share mutable arrays with input templates", () => {
  const result = buildTemplateTeamSuggestion(input, roles);
  getRole(result).deliverables.push("new");
  result.constraints.push("new");
  expect(roles[0].deliverables).toEqual(["计划"]);
  expect(input.constraints).toEqual(["不得合并代码"]);
});

it("retains user edits and supports mixed existing Agents and human members", () => {
  const result = buildTemplateTeamSuggestion(input, roles);
  const edited = { ...result, source: "manual", name: "用户修改", roles: [
    { ...getRole(result), agent: { kind: "existing_agent", agent_id: "a-1" } },
    { ...getRole(result, 1), agent: { kind: "member", member_id: "m-1" } },
  ] };
  expect(TeamSuggestionSchema.parse(edited)).toMatchObject({ name: "用户修改", source: "manual", roles: edited.roles });
});

it("refuses empty or unbounded templates", () => {
  expect(() => buildTemplateTeamSuggestion(input, [])).toThrow();
  expect(() => buildTemplateTeamSuggestion(input, Array.from({ length: 13 }, (_, i) => ({ ...roles[0], id: `role-${i}` })))).toThrow();
});

describe("strict suggestion boundary", () => {
  it.each([
    { schema_version: 2 }, { source: "auto-executed" }, { name: " " },
    { objective: "x".repeat(4097) }, { constraints: Array(21).fill("constraint") },
    { owner_id: "other" }, { status: "online" }, { client_request_id: "unconfirmed" },
  ])("rejects invalid or permission-bearing fields %j", (fields) => {
    expect(TeamSuggestionSchema.safeParse({ ...buildTemplateTeamSuggestion(input, roles), ...fields }).success).toBe(false);
  });

  it.each([
    { kind: "existing_agent", agent_id: "a-1", runtime_id: "r-1" },
    { kind: "member", member_id: "m-1", instructions: "override" },
    { kind: "new_agent", name: "new", description: "desc", instructions: "work", skill_ids: [], custom_env: { TOKEN: "secret" } },
    { kind: "new_agent", name: "new", description: "desc", instructions: "work", skill_ids: [], permission_scope: "workspace" },
  ])("rejects ambiguous or execution/permission payload %j", (agent) => {
    const result = buildTemplateTeamSuggestion(input, roles);
    expect(TeamSuggestionSchema.safeParse({ ...result, roles: [{ ...getRole(result), agent }] }).success).toBe(false);
  });
});
