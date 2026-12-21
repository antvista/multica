import { TeamSuggestionSchema, type TeamSuggestion } from "./team-suggestion";

export interface TeamSuggestionCatalog {
  workspace_id: string;
  agents: { id: string; runtime_bound: boolean }[];
  members: { id: string }[];
  runtimes: { id: string; model_ids: string[] }[];
  skill_ids: string[];
}

export type TeamSuggestionIssueCode =
  | "malformed" | "workspace_mismatch" | "duplicate_role" | "leader_missing"
  | "leader_must_be_agent" | "collaboration_invalid" | "duplicate_member"
  | "agent_unavailable" | "member_unavailable" | "runtime_required"
  | "runtime_unavailable" | "model_unavailable" | "skill_unavailable" | "duplicate_skill";

export interface TeamSuggestionIssue {
  code: TeamSuggestionIssueCode;
  role_id?: string;
}

/** Local preflight only: resource creation must re-authorize on the server. */
export function inspectTeamSuggestion(
  value: unknown,
  catalog: TeamSuggestionCatalog,
): { draft: TeamSuggestion | null; issues: TeamSuggestionIssue[]; can_build_team: boolean } {
  const parsed = TeamSuggestionSchema.safeParse(value);
  if (!parsed.success) {
    return { draft: null, issues: [{ code: "malformed" }], can_build_team: false };
  }
  const draft = parsed.data;
  const issues: TeamSuggestionIssue[] = [];
  const add = (code: TeamSuggestionIssueCode, role_id?: string) => {
    issues.push(role_id ? { code, role_id } : { code });
  };
  if (draft.workspace_id !== catalog.workspace_id) add("workspace_mismatch");
  const ids = new Set<string>();
  const resources = new Set<string>();
  const leader = draft.roles.find((role) => role.id === draft.leader_role_id);
  if (!leader) add("leader_missing");
  else if (leader.agent.kind === "member") add("leader_must_be_agent", leader.id);

  for (const role of draft.roles) {
    if (ids.has(role.id)) add("duplicate_role", role.id);
    ids.add(role.id);
    if (role.collaborates_with.some((target) => target === role.id || !draft.roles.some((other) => other.id === target))) {
      add("collaboration_invalid", role.id);
    }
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
