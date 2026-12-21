import { describe, expect, it } from "vitest";
import { buildTemplateTeamSuggestion, type TeamSuggestion } from "./team-suggestion";
import { inspectTeamSuggestion } from "./team-suggestion-inspection";

function draft(): TeamSuggestion {
  return buildTemplateTeamSuggestion(
    { workspace_id: "ws-1", name: "团队", objective: "交付", constraints: [], deliverables: [] },
    [{ id: "lead", title: "队长", responsibility: "协调", instructions: "规划", deliverables: ["计划"], acceptance: ["确认"] }],
  );
}
function getRole(value: TeamSuggestion) {
  const role = value.roles[0];
  if (!role) throw new Error("missing fixture role");
  return role;
}

const catalog = {
  workspace_id: "ws-1", agents: [{ id: "a-1", runtime_bound: true }, { id: "unbound", runtime_bound: false }],
  members: [{ id: "m-1" }], runtimes: [{ id: "r-1", model_ids: ["model-1"] }], skill_ids: ["s-1"],
};

it("reports an unbound new Agent instead of constructing a fake runtime", () => {
  const value = draft();
  const result = inspectTeamSuggestion(value, catalog);
  expect(result.issues).toEqual([{ code: "runtime_required", role_id: "lead" }]);
  expect(result.can_build_team).toBe(false);
  expect(result.draft).toEqual(value);
});

it("accepts a user's existing Agent choice from the supplied candidates", () => {
  const value = draft();
  getRole(value).agent = { kind: "existing_agent", agent_id: "a-1" };
  expect(inspectTeamSuggestion(value, catalog)).toMatchObject({ draft: value, issues: [], can_build_team: true });
});

it("accepts new Agent configuration with valid suggested runtime, model and Skill", () => {
  const value = draft();
  const agent = getRole(value).agent;
  if (agent.kind !== "new_agent") throw new Error("invalid fixture");
  Object.assign(agent, { runtime_id: "r-1", model: "model-1", skill_ids: ["s-1"] });
  expect(inspectTeamSuggestion(value, catalog).issues).toEqual([]);
  expect(agent.runtime_id).toBe("r-1");
});

it("allows a human member as a worker, but not as Squad leader", () => {
  const value = draft();
  getRole(value).agent = { kind: "existing_agent", agent_id: "a-1" };
  value.roles.push({ ...getRole(value), id: "human", collaborates_with: [], agent: { kind: "member", member_id: "m-1" } });
  expect(inspectTeamSuggestion(value, catalog).can_build_team).toBe(true);
  value.leader_role_id = "human";
  expect(inspectTeamSuggestion(value, catalog).issues).toContainEqual({ code: "leader_must_be_agent", role_id: "human" });
});

it("rejects malformed input without inventing a recoverable scheme", () => {
  expect(inspectTeamSuggestion({ owner_id: "other" }, catalog)).toEqual({ draft: null, issues: [{ code: "malformed" }], can_build_team: false });
});

it("does not treat a candidate list as cross-workspace authority", () => {
  const value = draft();
  getRole(value).agent = { kind: "existing_agent", agent_id: "a-1" };
  value.workspace_id = "other";
  expect(inspectTeamSuggestion(value, catalog)).toMatchObject({ issues: [{ code: "workspace_mismatch" }], can_build_team: false });
});

it("reports duplicate roles, absent leader and invalid collaboration references", () => {
  const value = draft();
  value.roles.push({ ...getRole(value), collaborates_with: ["lead", "missing"] });
  value.leader_role_id = "missing";
  const result = inspectTeamSuggestion(value, catalog);
  expect(result.issues).toContainEqual({ code: "duplicate_role", role_id: "lead" });
  expect(result.issues).toContainEqual({ code: "leader_missing" });
  expect(result.issues).toContainEqual({ code: "collaboration_invalid", role_id: "lead" });
});

it("does not allow an existing Agent twice under separate roles", () => {
  const value = draft();
  getRole(value).agent = { kind: "existing_agent", agent_id: "a-1" };
  value.roles.push({ ...getRole(value), id: "worker" });
  expect(inspectTeamSuggestion(value, catalog).issues).toEqual([{ code: "duplicate_member", role_id: "worker" }]);
});

describe("missing or revoked candidates", () => {
  it.each([
    { agent: { kind: "existing_agent", agent_id: "missing" }, code: "agent_unavailable" },
    { agent: { kind: "existing_agent", agent_id: "unbound" }, code: "runtime_required" },
    { agent: { kind: "member", member_id: "missing" }, code: "member_unavailable" },
  ])("reports $code while keeping user choice", ({ agent, code }) => {
    const value = draft();
    const edited = { ...value, roles: [{ ...getRole(value), agent }] };
    const result = inspectTeamSuggestion(edited, catalog);
    expect(result.issues).toContainEqual({ code, role_id: "lead" });
    expect(result.draft?.roles[0]?.agent).toEqual(agent);
    expect(result.can_build_team).toBe(false);
  });

  it.each([
    { fields: { runtime_id: "missing" }, code: "runtime_unavailable" },
    { fields: { runtime_id: "r-1", model: "label-not-id" }, code: "model_unavailable" },
    { fields: { runtime_id: "r-1", skill_ids: ["missing"] }, code: "skill_unavailable" },
    { fields: { runtime_id: "r-1", skill_ids: ["s-1", "s-1"] }, code: "duplicate_skill" },
  ])("reports $code for new Agent configuration", ({ fields, code }) => {
    const value = draft();
    Object.assign(getRole(value).agent, fields);
    const result = inspectTeamSuggestion(value, catalog);
    expect(result.issues).toContainEqual({ code, role_id: "lead" });
    expect(result.can_build_team).toBe(false);
  });
});
