import { z } from "zod";
import { TeamSuggestionSchema } from "./team-suggestion";

export const SquadConstructionScopeSchema = z.object({
  kind: z.enum(["workspace", "project", "squad"]), id: z.string().min(1), name: z.string(),
}).strict();
export const SquadConstructionOptionsSchema = z.object({
  workspace_id: z.string().min(1),
 ai: z.object({ available:z.boolean(),model:z.string() }).strict().optional(),
 runtimes: z.array(z.object({ id:z.string().min(1),name:z.string(),model_ids:z.array(z.string()) }).strict()).default([]),
  scopes: z.array(SquadConstructionScopeSchema),
  agents: z.array(z.object({ id: z.string().min(1), name: z.string(), runtime_bound: z.boolean() }).strict()),
  members: z.array(z.object({ id: z.string().min(1), name: z.string() }).strict()),
}).strict();
export const SquadConstructionResponseSchema = z.object({
  scope: SquadConstructionScopeSchema.omit({ name: true }), suggestion: TeamSuggestionSchema,
}).strict();
export type SquadConstructionOptions = z.infer<typeof SquadConstructionOptionsSchema>;
export interface SquadConstructionInput {
  workspace_id: string;
  scope: Pick<z.infer<typeof SquadConstructionScopeSchema>, "kind" | "id">;
  name: string;
  objective: string;
  constraints: string[];
  deliverables: string[];
  template: "delivery" | "data" | "general";
  locale: string;
 method?: "template" | "model";
 model?: string;
 acknowledged?: boolean;
}

export const SquadConstructionReceiptSchema = z.object({squad_id:z.string().min(1),agent_ids:z.array(z.string().min(1)),client_request_id:z.string().min(1)}).strict();
export type SquadConstructionReceipt = z.infer<typeof SquadConstructionReceiptSchema>;
export interface SquadConstructionConfirmation {
 client_request_id:string;
 scope: SquadConstructionInput["scope"];
 suggestion: z.infer<typeof TeamSuggestionSchema>;
 description?:string;
}
