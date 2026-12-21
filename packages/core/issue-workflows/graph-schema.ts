import { z } from "zod";

export const GraphObjectSchema = z.record(z.string(), z.unknown());
const scalar = z.union([z.string(), z.number(), z.boolean(), z.null()]);
export const GraphSchema = z.object({
  version: z.literal(1), entry: z.string().min(1),
  nodes: z.array(z.object({
    id: z.string().min(1), type: z.enum(["start", "task", "condition", "fork", "join", "end"]), label: z.string().optional(),
    next: z.array(z.string()).optional(),
    cases: z.array(z.object({ when: z.object({ path: z.string(), op: z.enum(["eq", "ne", "gt", "gte", "lt", "lte", "exists"]), value: scalar.optional() }), target: z.string() })).optional(),
    default: z.string().optional(),
  })).min(1).max(100),
});
const attempt = z.object({ attempt: z.number().int().positive(), status: z.enum(["succeeded", "failed"]), output: z.record(z.string(), z.unknown()).optional(), error: z.string().optional() });
export const GraphRunSchema = z.object({
  id: z.string(), issue_id: z.string(), workflow_id: z.string(), graph_version: z.number().int().positive(), owner_id: z.string(), revision: z.number().int().positive(), created_at: z.string(),
  state: z.object({
    graph: GraphSchema, input: z.record(z.string(), z.unknown()), status: z.enum(["active", "blocked", "succeeded", "cancelled"]),
    nodes: z.record(z.string(), z.object({ status: z.enum(["pending", "ready", "running", "succeeded", "failed", "skipped", "cancelled"]), attempt: z.number().int().positive(), output: z.record(z.string(), z.unknown()).optional(), error: z.string().optional(), route: z.array(z.string()).optional(), history: z.array(attempt).optional() })),
  }),
});
export const GraphPreviewSchema = z.object({ preview: z.literal(true), state: GraphRunSchema.shape.state });
export const GraphMockResultsSchema = z.record(z.string(), z.object({ output: GraphObjectSchema.optional(), error: z.string().max(2000).optional() }).strict().refine(result => (result.output !== undefined && !result.error) || (result.output === undefined && !!result.error), "Supply only a result object or a failure reason"));
export type GraphPreview = z.infer<typeof GraphPreviewSchema>;
export type GraphMockResults = z.infer<typeof GraphMockResultsSchema>;
export const GraphDefinitionResponseSchema = z.object({ version: z.number().int().nonnegative(), graph: GraphSchema.nullable() });
export const GraphRunsSchema = z.object({ runs: z.array(GraphRunSchema) });
export type WorkflowGraph = z.infer<typeof GraphSchema>;
export type WorkflowGraphRun = z.infer<typeof GraphRunSchema>;
export type GraphAction = { type: "start" | "succeed" | "fail" | "retry" | "cancel"; node_id?: string; attempt?: number; output?: Record<string, unknown>; error?: string };
