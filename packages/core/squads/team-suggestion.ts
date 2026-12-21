import { z } from "zod";

const id = z.string().trim().min(1).max(128);
const text = z.string().trim().min(1).max(4096);
const items = z.array(text).max(20);
const AgentChoiceSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("existing_agent"), agent_id: id }).strict(),
  z.object({ kind: z.literal("member"), member_id: id }).strict(),
  z.object({
    kind: z.literal("new_agent"),
    name: z.string().trim().min(1).max(200),
    description: text,
    instructions: z.string().trim().min(1).max(32768),
    runtime_id: id.optional(),
    model: id.optional(),
    skill_ids: z.array(id).max(20),
  }).strict(),
]);

export const TeamSuggestionSchema = z.object({
  schema_version: z.literal(1),
  source: z.enum(["template", "model", "manual"]),
  workspace_id: id,
  name: z.string().trim().min(1).max(200),
  objective: text,
  constraints: items,
  deliverables: items,
  leader_role_id: id,
  roles: z.array(z.object({
    id,
    title: z.string().trim().min(1).max(200),
    responsibility: text,
    reason: text,
    deliverables: items.min(1),
    acceptance: items.min(1),
    collaborates_with: z.array(id).max(20),
    agent: AgentChoiceSchema,
  }).strict()).min(1).max(12),
}).strict();

export type TeamSuggestion = z.infer<typeof TeamSuggestionSchema>;

export interface TeamRoleTemplate {
  id: string;
  title: string;
  responsibility: string;
  instructions: string;
  deliverables: string[];
  acceptance: string[];
}

export function formatTeamSuggestionInstructions(draft: TeamSuggestion): string {
  return [draft.objective, ...draft.constraints.map((text) => `Constraint: ${text}`), ...draft.deliverables.map((text) => `Deliverable: ${text}`), ...draft.roles.map((role) => {
    const selected = role.agent.kind === "existing_agent" ? role.agent.agent_id : role.agent.kind === "member" ? role.agent.member_id : role.agent.name;
    return [ `${role.title} [${role.id}] assigned to ${role.agent.kind}:${selected}`, role.responsibility,
      `Deliverables: ${role.deliverables.join("; ")}`, `Acceptance: ${role.acceptance.join("; ")}`, `Collaborates with: ${role.collaborates_with.join(", ")}` ].join("\n");
  })].join("\n\n");
}

export function buildTemplateTeamSuggestion(
  input: Pick<TeamSuggestion, "workspace_id" | "name" | "objective" | "constraints" | "deliverables">,
  templates: TeamRoleTemplate[],
): TeamSuggestion {
  return TeamSuggestionSchema.parse({
    ...input,
    schema_version: 1,
    source: "template",
    leader_role_id: templates[0]?.id,
    roles: templates.map((role) => ({
      id: role.id,
      title: role.title,
      responsibility: role.responsibility,
      reason: role.responsibility,
      deliverables: [...role.deliverables],
      acceptance: [...role.acceptance],
      collaborates_with: templates.filter((other) => other.id !== role.id).map((other) => other.id),
      agent: {
        kind: "new_agent",
        name: role.title,
        description: role.responsibility,
        instructions: [role.instructions, input.objective, ...input.constraints].join("\n\n"),
        skill_ids: [],
      },
    })),
  });
}
